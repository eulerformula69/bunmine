"""Text quality metrics and their reusable cache for mining recommendations."""
from __future__ import annotations

import contextlib
import hashlib
import json
import re
import unicodedata
from pathlib import Path

from backend.services.anki_highlight_store import write_json_atomic
from backend.services.japanese_analysis_service import analysis_units
from backend.services.vocabulary_coverage import HAN, KANA, SPEAKER
from backend.settings import Settings


QUALITY_WEIGHT_L = 0.25
QUALITY_WEIGHT_C = 0.30
QUALITY_WEIGHT_I = 0.20
QUALITY_WEIGHT_T = 0.15
QUALITY_WEIGHT_G = 0.10

_JP_CHAR_RE = re.compile(f"[{HAN}{KANA}]")
_CLOSED_END_RE = re.compile(r"[。！？!?」』）\)]+$")
_OPEN_BRACKET_RE = re.compile(r"[「『（\(\[【][^」』）\)\]】]*$")
_ELLIPSIS_RE = re.compile(r"(?:…|\.{2,}|・・・+|ーー+)$")
_LEADING_CONNECTIVE_RE = re.compile(
    r"^(?:だから|それで|というわけで|しかし|でも|ところが|それに|そして|なので|じゃあ|それじゃ|なら|だけど|けど|けれども|つまり|要するに|だって)"
)
_DEMONSTRATIVE_RE = re.compile(
    r"^(?:それ|あれ|これ|その|あの|この|あいつ|そいつ|こいつ|あそこ|そこ|ここ)(?:[はがをにでともへ]|って|じゃ|の件|のこと|の話)?"
)
_REACTION_PHRASES = {
    "そう", "そうだ", "そうだね", "そうですね", "そうか", "そうかも", "そうだよ",
    "もちろん", "うん", "ううん", "はい", "いいえ", "ええ", "ああ", "おお",
    "え", "えっ", "えー", "はぁ", "へえ", "へー", "ふーん", "なるほど",
    "わかった", "分かった", "了解", "りょうかい", "よし", "まあ", "まぁ",
    "いや", "うそ", "嘘", "マジ", "まじ", "本当", "ほんと", "ほんとう",
}
_SOUND_LABEL = re.compile(
    r"[（(][^（）()\n]*(?:[のるくすむぐうつぶぬ]音|鳴き声|息づかい|さえずり|テーマ曲?|効果音|拍手)[）)]"
)


def sound_label_ranges(sentence):
    """Match sound captions, keeping ordinary parenthesized dialogue eligible."""
    return [(len(sentence[:m.start()].encode("utf-16-le")) // 2, len(sentence[:m.end()].encode("utf-16-le")) // 2)
            for m in _SOUND_LABEL.finditer(sentence)]


_MUSIC_OR_SFX_RE = re.compile(r"[♪♫♬♩]")
_MULTI_SPEAKER_RE = re.compile(r"(?:^|\n)\s*[-―—–ー]\s*\S+.*\n\s*[-―—–ー]\s*\S+")
_TRANSLATOR_LATIN_RE = re.compile(r"[A-Za-z]{3,}(?:\s+[A-Za-z]{2,}){1,}")
_BRACKETED_FULL_RE = re.compile(r"^\s*[（\(\[【][^）\)\]】]+[）\)\]】]\s*$")
_CONJUNCTIVE_ENDINGS = {
    "ので", "から", "のに", "たら", "なら", "れば", "ば", "し", "ながら", "つつ", "けれど", "けど",
}
_CLAUSE_CONNECTORS = {
    "ば", "たら", "なら", "ので", "から", "のに", "けれど", "けれども",
    "けど", "が", "し", "ても", "でも", "つつ", "ながら",
}
_STUTTER_RE = re.compile(r"([ぁ-んァ-ヶ一-鿿]{1,3})[、,\s・…]\1")
_PUNCT_REPEAT_RE = re.compile(r"[！!？?ー〜～・…]{3,}")
_FINAL_PARTICLE_END = {"よ", "ね", "な", "ぞ", "ぜ", "さ", "わ", "か", "の", "よな", "よね", "かな"}


def _clamp(value: float, low: float = 0.0, high: float = 100.0) -> float:
    return max(low, min(high, value))


def _strip_speakers(text: str) -> str:
    return SPEAKER.sub("", text).strip()


def _clean_jp_length(text: str) -> int:
    cleaned = unicodedata.normalize("NFKC", _strip_speakers(text))
    return len(_JP_CHAR_RE.findall(cleaned))


def _is_punctuation_token(unit: dict) -> bool:
    pos = unit.get("pos") or ()
    return bool(pos and pos[0] in {"補助記号", "記号", "空白"})


def _spoken_units(sentence: str, units: list[dict]) -> list[dict]:
    speakers = [
        (len(sentence[:m.start()].encode("utf-16-le")) // 2, len(sentence[:m.end()].encode("utf-16-le")) // 2)
        for m in SPEAKER.finditer(sentence)
    ]
    result = []
    for unit in units:
        if _is_punctuation_token(unit):
            continue
        if any(start <= unit["start"] and unit["end"] <= end for start, end in speakers):
            continue
        result.append(unit)
    return result


def _eligible_lexical_count(sentence: str, units: list[dict]) -> int:
    speakers = [
        (len(sentence[:m.start()].encode("utf-16-le")) // 2, len(sentence[:m.end()].encode("utf-16-le")) // 2)
        for m in SPEAKER.finditer(sentence)
    ]
    count = 0
    for unit in units:
        if unit.get("role") != "lexical":
            continue
        pos = unit.get("pos") or ()
        if "固有名詞" in pos and "人名" in pos:
            continue
        if any(start <= unit["start"] and unit["end"] <= end for start, end in speakers):
            continue
        surface = unicodedata.normalize("NFKC", unit["surface"])
        if re.search(f"[{HAN}]", surface) or re.fullmatch(f"[{KANA}ー]+", surface):
            count += 1
    return count


def _length_score(sentence: str, units: list[dict]) -> tuple[float, list[str], dict]:
    reasons = []
    lex_count = _eligible_lexical_count(sentence, units)
    jp_chars = _clean_jp_length(sentence)
    spoken = _spoken_units(sentence, units)

    if lex_count <= 1:
        score = 40.0
        # Boost single-word complete imperative / standalone predicate
        has_predicate = any(
            (u.get("pos") or ("",))[0] in {"動詞", "形容詞", "形状詞"}
            for u in spoken
        )
        ends_exclamation = bool(re.search(r"[！!]$", sentence.strip()))
        is_imperative = any(
            len(u.get("pos") or ()) >= 6 and u["pos"][5].startswith("命令形")
            for u in spoken
        )
        if has_predicate and (is_imperative or ends_exclamation):
            score = 65.0
            reasons.append("short_complete_predicate")
        else:
            reasons.append("very_short")
    elif lex_count == 2:
        score = 75.0
    elif lex_count <= 8:
        score = 100.0
    elif lex_count <= 12:
        score = 85.0
    elif lex_count <= 18:
        score = 60.0
        reasons.append("long_sentence")
    else:
        score = 30.0
        reasons.append("very_long_sentence")

    if jp_chars > 100:
        score = min(score, 30.0)
        if "very_long_sentence" not in reasons:
            reasons.append("very_long_sentence")
    elif jp_chars > 50:
        score = min(score, 70.0)
        if "long_sentence" not in reasons:
            reasons.append("long_sentence")

    stats = {"lexicalUnits": lex_count, "jpChars": jp_chars, "morphemes": len(spoken)}
    return score, reasons, stats


def _completeness_score(sentence: str, units: list[dict], *, has_next_close: bool = False) -> tuple[float, list[str]]:
    score = 55.0
    reasons = []
    text = _strip_speakers(sentence).strip()
    spoken = _spoken_units(sentence, units)
    if not spoken:
        return 0.0, ["empty"]

    last = spoken[-1]
    last_pos = last.get("pos") or ("", "", "", "", "", "")
    last_pos0 = last_pos[0] if len(last_pos) > 0 else ""
    last_pos1 = last_pos[1] if len(last_pos) > 1 else ""
    last_conj = last_pos[5] if len(last_pos) > 5 else ""

    has_final_particle = last_pos0 == "助詞" and last_pos1 == "終助詞"
    core = spoken[-2] if has_final_particle and len(spoken) >= 2 else last
    core_pos = core.get("pos") or ("", "", "", "", "", "")
    core_pos0 = core_pos[0] if len(core_pos) > 0 else ""
    core_conj = core_pos[5] if len(core_pos) > 5 else ""
    core_surface = core.get("surface", "")

    finished_predicate = (
        core_pos0 in {"動詞", "形容詞", "助動詞"}
        and (core_conj.startswith("終止形") or core_conj.startswith("命令形"))
    ) or (
        core_pos0 == "助動詞" and core.get("lemma") in {"だ", "です", "ます", "た", "ない", "う", "よう"}
    )
    conversational_complete = (
        core_pos0 == "助詞"
        and core_surface in {"て", "で", "けど", "けれど", "けども"}
        and not has_next_close
    ) or (
        last_pos0 == "名詞" and bool(re.search(r"[！!？?。]$", text))
    ) or (
        last_pos0 == "形状詞" and not has_next_close
    )

    if finished_predicate:
        score += 30.0
        reasons.append("complete_predicate")
    elif conversational_complete:
        score += 20.0
        reasons.append("conversational_complete")

    if has_final_particle and (finished_predicate or core_pos0 in {"名詞", "形状詞", "形容詞", "動詞", "助動詞"}):
        score += 10.0
    elif (
        last.get("surface") in _FINAL_PARTICLE_END
        and last_pos0 == "助詞"
        and last_pos1 == "副助詞"
    ):
        score += 5.0

    if _CLOSED_END_RE.search(text):
        score += 5.0

    explicit_continuation = (
        (
            last_pos0 in {"動詞", "形容詞", "助動詞"}
            and (last_conj.startswith("連用形") or last_conj.startswith("仮定形"))
        )
        or (last_pos0 == "助詞" and last_pos1 == "接続助詞" and last.get("surface") in _CONJUNCTIVE_ENDINGS)
    )
    if explicit_continuation and (has_next_close or last_conj.startswith("仮定形")):
        if not conversational_complete:
            score -= 30.0
            reasons.append("incomplete_continuation")
    elif last_pos0 == "助詞" and last_pos1 == "格助詞" and has_next_close:
        score -= 30.0
        reasons.append("incomplete_continuation")

    if _OPEN_BRACKET_RE.search(text) or text.endswith(("、", ",")):
        score -= 15.0
        reasons.append("open_punctuation")

    if _ELLIPSIS_RE.search(text):
        score -= 15.0
        reasons.append("ellipsis_or_cutoff")

    return _clamp(score), reasons


def _independence_score(
    sentence: str,
    units: list[dict],
    *,
    has_prev_close: bool = False,
    has_next_close: bool = False,
    prev_incomplete: bool = False,
    curr_incomplete: bool = False,
) -> tuple[float, list[str]]:
    score = 100.0
    reasons = []
    text = _strip_speakers(sentence).strip()
    bare = re.sub(r"[。！？!?…、,\s「」『』（）\(\)]+", "", text)

    if bare in _REACTION_PHRASES:
        score -= 30.0
        reasons.append("reaction_only")
        return _clamp(score), reasons

    connective_match = _LEADING_CONNECTIVE_RE.search(text)
    if connective_match:
        score -= 15.0
        reasons.append("leading_connective")
    else:
        demo_match = _DEMONSTRATIVE_RE.search(text)
        if demo_match:
            score -= 15.0
            reasons.append("demonstrative_reference")

    content_units = [
        u for u in units
        if u.get("role") == "lexical"
    ]
    if content_units:
        person_names = sum(
            1 for u in content_units
            if "固有名詞" in (u.get("pos") or ()) and "人名" in (u.get("pos") or ())
        )
        if person_names / len(content_units) > (1.0 / 3.0):
            score -= 15.0
            reasons.append("heavy_proper_names")

    if (has_prev_close and prev_incomplete) or (has_next_close and curr_incomplete):
        score -= 25.0
        reasons.append("depends_on_neighbor")

    return _clamp(score), reasons


def _cleanliness_score(sentence: str, units: list[dict]) -> tuple[float, list[str]]:
    score = 100.0
    reasons = []
    text = _strip_speakers(sentence).strip()

    if _MULTI_SPEAKER_RE.search(text) or len(SPEAKER.findall(sentence)) >= 2:
        score -= 25.0
        reasons.append("multiple_speakers")

    spoken = _spoken_units(sentence, units)
    if spoken:
        interjections = sum(1 for u in spoken if u.get("role") == "interjection")
        if interjections / len(spoken) >= 0.4 or _PUNCT_REPEAT_RE.search(text):
            score -= 15.0
            reasons.append("filler_or_repeated_marks")

    if _TRANSLATOR_LATIN_RE.search(text):
        score -= 30.0
        reasons.append("mixed_language")

    if _MUSIC_OR_SFX_RE.search(text) or _BRACKETED_FULL_RE.match(sentence.strip()):
        score -= 30.0
        reasons.append("suspected_non_dialogue")

    if _STUTTER_RE.search(text):
        score -= 10.0
        reasons.append("repeated_phrase")

    return _clamp(score), reasons


def _complexity_score(sentence: str, units: list[dict]) -> tuple[float, list[str]]:
    score = 100.0
    reasons = []
    spoken = _spoken_units(sentence, units)
    if not spoken:
        return 100.0, reasons

    predicate_chains = 0
    aux_run = 0
    max_aux_run = 0
    in_predicate = False
    connectors = 0
    toiu_count = 0

    for i, unit in enumerate(spoken):
        pos = unit.get("pos") or ("", "")
        pos0 = pos[0] if len(pos) > 0 else ""
        pos1 = pos[1] if len(pos) > 1 else ""
        surface = unit.get("surface", "")

        if pos0 in {"動詞", "形容詞"} and unit.get("role") == "lexical":
            predicate_chains += 1
            in_predicate = True
            aux_run = 0
        elif pos0 == "助動詞" or unit.get("role") == "auxiliary":
            if in_predicate:
                aux_run += 1
                max_aux_run = max(max_aux_run, aux_run)
        else:
            in_predicate = False
            aux_run = 0

        if pos0 == "助詞" and pos1 == "接続助詞" and surface in _CLAUSE_CONNECTORS:
            connectors += 1

        if surface == "と" and i + 1 < len(spoken) and spoken[i + 1].get("lemma") in {"言う", "いう"}:
            toiu_count += 1

    extra_predicates = max(0, predicate_chains - 1)
    if extra_predicates:
        penalty = min(45.0, extra_predicates * 15.0)
        score -= penalty
        if penalty >= 30.0:
            reasons.append("complex_structure")

    if connectors:
        score -= min(30.0, connectors * 10.0)

    if toiu_count:
        score -= min(20.0, toiu_count * 10.0)

    if max_aux_run > 4:
        score -= 10.0
        if "complex_structure" not in reasons:
            reasons.append("complex_structure")

    return _clamp(score), reasons


def _cue_looks_incomplete(sentence: str, units: list[dict]) -> bool:
    spoken = _spoken_units(sentence, units)
    if not spoken:
        return False
    text = _strip_speakers(sentence).strip()
    if _ELLIPSIS_RE.search(text) or text.endswith(("、", ",")):
        return True
    last = spoken[-1]
    pos = last.get("pos") or ("", "", "", "", "", "")
    pos0 = pos[0] if len(pos) > 0 else ""
    pos1 = pos[1] if len(pos) > 1 else ""
    conj = pos[5] if len(pos) > 5 else ""
    if pos0 == "助詞" and pos1 in {"接続助詞", "格助詞", "係助詞"}:
        return True
    return pos0 in {"動詞", "形容詞", "助動詞"} and (conj.startswith("連用形") or conj.startswith("仮定形"))


def evaluate_sentence_quality(
    sentence: str,
    units: list[dict],
    *,
    has_prev_close: bool = False,
    has_next_close: bool = False,
    prev_incomplete: bool = False,
    curr_incomplete: bool = False,
) -> dict:
    l_score, l_reasons, stats = _length_score(sentence, units)
    c_score, c_reasons = _completeness_score(sentence, units, has_next_close=has_next_close)
    i_score, i_reasons = _independence_score(
        sentence,
        units,
        has_prev_close=has_prev_close,
        has_next_close=has_next_close,
        prev_incomplete=prev_incomplete,
        curr_incomplete=curr_incomplete,
    )
    t_score, t_reasons = _cleanliness_score(sentence, units)
    g_score, g_reasons = _complexity_score(sentence, units)

    q_score = (
        QUALITY_WEIGHT_L * l_score
        + QUALITY_WEIGHT_C * c_score
        + QUALITY_WEIGHT_I * i_score
        + QUALITY_WEIGHT_T * t_score
        + QUALITY_WEIGHT_G * g_score
    )
    reasons = list(dict.fromkeys([*l_reasons, *c_reasons, *i_reasons, *t_reasons, *g_reasons]))
    return {
        "Q": round(q_score, 2),
        "L": round(l_score, 2),
        "C": round(c_score, 2),
        "I": round(i_score, 2),
        "T": round(t_score, 2),
        "G": round(g_score, 2),
        "reasons": reasons,
        "stats": stats,
    }


def _quality_cache_path(settings: Settings, scope_key: str) -> Path:
    return settings.data_dir / "recommendation-quality-cache" / f"{scope_key}.json"


def _load_quality_cache_bundle(settings: Settings | None, scope_key: str) -> dict[str, dict]:
    if settings is None:
        return {}
    path = _quality_cache_path(settings, scope_key)
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_quality_cache_bundle(settings: Settings | None, scope_key: str, bundle: dict[str, dict]) -> None:
    if settings is None:
        return
    with contextlib.suppress(OSError):
        write_json_atomic(_quality_cache_path(settings, scope_key), bundle)


def _quality_cache_key(
    sentence: str,
    has_prev_close: bool,
    has_next_close: bool,
    prev_incomplete: bool,
    curr_incomplete: bool,
) -> str:
    raw = f"{int(has_prev_close)}{int(has_next_close)}{int(prev_incomplete)}{int(curr_incomplete)}:{sentence}"
    return hashlib.blake2b(raw.encode("utf-8"), digest_size=12).hexdigest()


def _cached_quality(
    bundle: dict[str, dict],
    sentence: str,
    units: list[dict],
    *,
    has_prev_close: bool = False,
    has_next_close: bool = False,
    prev_incomplete: bool = False,
    curr_incomplete: bool = False,
    dirty_flag: list[bool] | None = None,
) -> dict:
    key = _quality_cache_key(sentence, has_prev_close, has_next_close, prev_incomplete, curr_incomplete)
    cached = bundle.get(key)
    if cached is not None:
        return cached
    result = evaluate_sentence_quality(
        sentence,
        units,
        has_prev_close=has_prev_close,
        has_next_close=has_next_close,
        prev_incomplete=prev_incomplete,
        curr_incomplete=curr_incomplete,
    )
    bundle[key] = result
    if dirty_flag is not None:
        dirty_flag[0] = True
    return result


def cached_merged_units(bundle: dict[str, dict], sentence: str, dirty_flag: list[bool]) -> list[dict]:
    key = "units:" + hashlib.blake2b(sentence.encode("utf-8"), digest_size=16).hexdigest()
    cached = bundle.get(key)
    if isinstance(cached, dict) and isinstance(cached.get("units"), list):
        return cached["units"]
    units = analysis_units(sentence)
    bundle[key] = {"units": units}
    dirty_flag[0] = True
    return units
