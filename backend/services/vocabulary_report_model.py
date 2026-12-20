from __future__ import annotations

import re
import unicodedata
from collections import Counter
from collections.abc import Iterable
from backend.services.japanese_analysis_service import candidate_keys
from backend.services.anki_readings import has_dictionary_reading, vocabulary_index, resolve_status, note_reading
from backend.services.anki_word_model import STATUS_PRIORITY
from backend.services.lexical_matching import match_units
from backend.text_processing import normalize_key, strip_html

STATUSES = {"not_in_anki", "new", "learning", "young", "mature", "suspended", "known_basic"}
PARTICLE_LIKE_FORMS = {
    "は",
    "が",
    "を",
    "に",
    "へ",
    "と",
    "で",
    "も",
    "の",
    "ん",
    "から",
    "まで",
    "より",
    "や",
    "か",
    "ね",
    "よ",
    "な",
    "ぞ",
    "ぜ",
    "さ",
    "わ",
    "って",
    "ったら",
    "けど",
    "けれど",
    "ので",
    "のに",
    "とか",
    "という",
    "なんて",
    "しか",
    "だけ",
    "ほど",
    "くらい",
    "ぐらい",
    "ばかり",
    "でも",
    "ても",
}
AUXILIARY_LIKE_FORMS = {
    "だ",
    "た",
    "ない",
    "ます",
    "う",
    "れる",
    "さん",
    "どう",
    "まし",
    "あっ",
    "お",
    "たい",
    "っす",
    "なん",
    "じゃん",
    "もの",
    "あ",
    "たち",
    "ぬ",
    "ら",
    "く",
    "ちゃう",
    "うい",
    "られる",
    "おお",
    "ええ",
    "たく",
    "がる",
    "おっ",
    "ご",
    "しまう",
    "す",
    "では",
    "はっ",
    "ほら",
    "り",
    "ま",
    "おい",
}
HONORIFIC_SUFFIX_FORMS = {
    "ちゃん",
    "ちゃま",
    "たん",
    "さん",
    "さま",
    "様",
    "くん",
    "君",
    "先生",
    "先輩",
    "後輩",
    "氏",
    "殿",
    "どの",
    "閣下",
    "陛下",
    "上様",
    "姉さん",
    "兄さん",
    "お姉さん",
    "お兄さん",
}


def plain_anki_text(value: object) -> str:
    text = re.sub(r"\[sound:[^\]]+\]", "", str(value or ""), flags=re.I)
    text = re.sub(r"<\s*(br|div|p)\b[^>]*>", " ", text, flags=re.I)
    return " ".join(strip_html(text).split())


def pick_sentence(fields: dict, names: list[str]) -> str:
    for name in names:
        field = fields.get(name, {}) if isinstance(fields, dict) else {}
        value = field.get("value") if isinstance(field, dict) else field
        cleaned = plain_anki_text(value)
        if cleaned:
            return cleaned
    return ""


def _known_index(known: dict) -> dict:
    index = {}
    for word, info in known.items():
        key = normalize_key(word)
        if not key or not isinstance(info, dict):
            continue
        rank = STATUS_PRIORITY.get(info.get("status"), 0)
        if rank and (key not in index or rank > STATUS_PRIORITY[index[key][1]["status"]]):
            index[key] = (word, info)
    return index


def _match(token: dict, known: dict, known_basic: dict) -> tuple[str, dict, str]:
    surface, basic = str(token.get("surface") or ""), str(token.get("basic") or "")
    candidates = candidate_keys(*token.get("candidates", [surface, basic]))
    surface_key, basic_key = normalize_key(surface), normalize_key(basic)

    for candidate in candidates:
        if candidate in known and candidate not in known_basic:
            word, info = known[candidate]
            match_type = "basic_form" if candidate == basic_key else "inflected"
            if candidate == surface_key:
                match_type = "exact"
            return word, info, match_type
        if candidate in known_basic:
            match_type = "exact" if candidate == surface_key else "basic_form"
            return known_basic[candidate], {"status": "known_basic"}, match_type
    return (basic if basic and basic != "*" else surface), {}, "unknown"


def is_non_lexical_token(
    token: dict,
    include_particles: bool = False,
    include_auxiliary_forms: bool = False,
) -> bool:
    surface = str(token.get("surface") or "").strip()
    pos = str(token.get("pos") or "")
    pos_detail = str(token.get("posDetail") or "")
    if not surface or pos in {"記号", "フィラー"}:
        return True
    if role := token.get("role"):
        if role == "particle":
            return not include_particles
        if role in {"auxiliary", "grammar", "interjection"}:
            return not include_auxiliary_forms
        return role != "lexical"
    if surface in HONORIFIC_SUFFIX_FORMS:
        return True
    if not include_particles and (pos == "助詞" or surface in PARTICLE_LIKE_FORMS):
        return True
    if not include_auxiliary_forms and (pos == "助動詞" or surface in AUXILIARY_LIKE_FORMS):
        return True
    if pos_detail == "数" or all(character.isnumeric() for character in surface):
        return True
    return all(unicodedata.category(character)[0] in {"P", "S", "Z", "C"} for character in surface)


def _report_tokens(cue, statuses, readings):
    tokens = cue.get("tokens", [])
    if not cue.get("units"):
        yield from tokens
        return
    matches = match_units(cue["units"], statuses, readings)
    by_start = {m["first"]: m for m in matches["highlights"] if m["coveredUnitIndices"]}
    consumed = set()
    for i, token in enumerate(tokens):
        if i in consumed:
            continue
        match = by_start.get(i)
        if not match:
            unit = cue["units"][i]
            keys = [key for key in token["candidates"] if resolve_status(unit, key, statuses, readings)]
            yield {**token, "candidates": keys,
                   "cardReading": normalize_key(unit["reading"]) if has_dictionary_reading(unit) else ""}
            continue
        parts = tokens[i:match["last"] + 1]
        consumed.update(match["coveredUnitIndices"])
        unit = cue["units"][i]
        reading_specific = has_dictionary_reading(unit) and (match["basis"] == "word"
                                                            or match["key"] in unit.get("equivalents", []))
        yield {**token, "role": "lexical", "candidates": [match["key"]],
               "surface": "".join(part["surface"] for part in parts),
               "reading": "".join(part["reading"] for part in parts),
               "cardReading": normalize_key(unit["reading"]) if reading_specific else ""}


def build_report_rows(
    series: str,
    cues: Iterable[dict],
    known: dict,
    known_basic: set[str],
    statuses: set[str],
    include_particles: bool = False,
    include_auxiliary_forms: bool = False,
):
    known_index = _known_index(known)
    basic_index = {normalize_key(word): word for word in sorted(known_basic)}
    effective, readings = vocabulary_index(known, known_basic)
    occurrences, all_statuses, unique_statuses = [], Counter(), {}
    for cue in cues:
        seen_positions = set()
        for token in _report_tokens(cue, effective, readings):
            surface = str(token.get("surface") or "").strip()
            if is_non_lexical_token(token, include_particles, include_auxiliary_forms):
                continue
            position_key = (cue.get("episodeId"), cue.get("start"), token.get("position"))
            if position_key in seen_positions:
                continue
            seen_positions.add(position_key)
            word, info, match_type = _match(token, known_index, basic_index)
            if (specific := readings.get(normalize_key(word))) and (reading := token.get("cardReading")):
                status = specific.get(reading)
                if status and info:
                    if note_reading(info.get("fields")) != reading:
                        info = {"status": status}
                    else:
                        info = {**info, "status": status}
            if not token.get("role"):
                if word in HONORIFIC_SUFFIX_FORMS:
                    continue
                if not include_particles and word in PARTICLE_LIKE_FORMS:
                    continue
                if not include_auxiliary_forms and word in AUXILIARY_LIKE_FORMS:
                    continue
            status = str(info.get("status") or "not_in_anki")
            if status not in STATUSES:
                status = "not_in_anki"
            all_statuses[status] += 1
            unique_statuses[word] = status
            if status not in statuses:
                continue
            occurrences.append(
                {
                    "series": series,
                    "episode": cue.get("episode"),
                    "episode_id": cue.get("episodeId"),
                    "start": cue.get("start"),
                    "end": cue.get("end"),
                    "word": word,
                    "surface": surface,
                    "reading": token.get("reading") or "",
                    "pos": token.get("pos") or "",
                    "status": status,
                    "sentence": cue.get("sentence") or "",
                    "anki_sentence": info.get("sentence") or "",
                    "deck": info.get("deck") or "",
                    "note_id": info.get("noteId") or "",
                    "card_ids": info.get("cardIds") or [],
                    "match_type": match_type,
                    "match_count": info.get("matchCount", 1),
                }
            )
    grouped = {}
    for row in occurrences:
        item = grouped.setdefault(row["word"], {**row, "surfaces": set(), "episodes": set(), "count": 0})
        item["surfaces"].add(row["surface"])
        item["episodes"].add(row["episode_id"])
        item["count"] += 1
    summary = sorted(grouped.values(), key=lambda row: (-row["count"], -len(row["episodes"]), row["word"]))
    all_statuses["__unique__"] = len(unique_statuses)
    for status in STATUSES:
        all_statuses[f"__unique_{status}"] = sum(1 for value in unique_statuses.values() if value == status)
    return summary, occurrences, all_statuses
