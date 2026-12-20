import threading
from functools import lru_cache
from hashlib import file_digest
from importlib.metadata import version
from sudachipy import SplitMode

from backend.services.lexical_candidates import build_spans
from backend.services.sudachi_variants import (
    SYSTEM_DICT, discard_unindexed_variant_aliases, equivalent_spellings, get_dictionary,
)
from backend.text_processing import normalize_key

ANALYSIS_VERSION = "sudachi-a-evidence-v7"
ORTHOGRAPHIC_VARIANTS = {"有り難う": "有難う"}
CONTENT_POS = {"名詞", "動詞", "形容詞", "形状詞", "副詞", "連体詞"}



@lru_cache(maxsize=1)
def dictionary_version() -> str:
    with SYSTEM_DICT.open("rb") as stream:
        digest = file_digest(stream, "sha256").hexdigest()
    return f"{version('sudachidict_core')}:{digest}"


_tokenizer_lock = threading.Lock()
_tokenizer = None


def _neighbors(tokens: list[dict], index: int, step: int):
    while 0 <= index + step < len(tokens):
        current, neighbor = tokens[index], tokens[index + step]
        left, right = (current, neighbor) if step > 0 else (neighbor, current)
        if left["end"] != right["start"]:
            break
        yield neighbor
        index += step


def _construction_role(token: dict, previous: dict | None, before: dict | None,
                       following: dict | None, after: dict | None) -> str | None:
    pos, detail = token["pos"]
    if detail == "助動詞語幹":
        return "grammar"
    if (pos == "動詞" and token["dict"] in {"する", "なる"}
            and previous and previous["surface"] == "に" and before and before["role"] == "grammar"):
        return "auxiliary"
    if pos != "名詞" or not previous or not following:
        return None
    if (token["dict"] == "こと" and previous["pos"][0] == "動詞"
            and previous["pos_full"][5].startswith("連体形") and following["surface"] == "に"
            and after and after["pos"][0] == "動詞" and after["dict"] in {"する", "なる"}):
        return "grammar"
    if (token["dict"] == "もの" and previous["dict"] == "た" and previous["pos"][0] == "助動詞"
            and following["dict"] == "だ" and following["pos"][0] == "助動詞"):
        return "grammar"
    return None


def lexical_role(token: dict, previous: dict | None, before: dict | None,
                 following: dict | None, after: dict | None) -> str:
    pos, detail = token["pos"]
    if pos == "助詞":
        return "particle"
    if pos == "感動詞":
        return "interjection"
    if pos == "助動詞":
        return "auxiliary"
    if pos == "接尾辞":
        return "suffix"
    if role := _construction_role(token, previous, before, following, after):
        return role
    if detail == "非自立可能" and previous:
        previous_pos, previous_detail = previous["pos"]
        if (previous_pos == "助詞" and previous_detail == "接続助詞"
                and previous["surface"] in {"て", "で"} and pos == "動詞"):
            return "auxiliary"
        if pos == "形容詞" and previous_pos in {"動詞", "形容詞", "助動詞"}:
            return "auxiliary"
        if pos == "動詞" and previous["pos_full"][2] == "サ変可能" and token["dict"] == "する":
            return "auxiliary"
    # Sudachi exposes pronouns as a top-level POS, unlike IPADIC.
    # Keep them eligible for highlighting without changing the i+N policy.
    if pos == "代名詞" or detail in {"数詞", "助数詞", "代名詞"}:
        return "nominal_function"
    if pos in CONTENT_POS:
        return "lexical"
    return "nonlexical"


def candidate_keys(*values: str) -> list[str]:
    return list(dict.fromkeys(key for value in values if (key := normalize_key(value)) and key != "*"))


def token_candidates(token: dict) -> list[str]:
    canonical = token["norm"]
    return candidate_keys(token["surface"], token["dict"], canonical, ORTHOGRAPHIC_VARIANTS.get(canonical, ""))


def _utf16_offsets(text: str) -> list[int]:
    offsets = [0]
    for char in text:
        offsets.append(offsets[-1] + (2 if ord(char) > 0xFFFF else 1))
    return offsets


@lru_cache(maxsize=8000)
def tokenize(text: str) -> tuple[dict, ...]:
    global _tokenizer
    offsets = _utf16_offsets(text)
    tokens = []
    with _tokenizer_lock:
        if _tokenizer is None:
            _tokenizer = get_dictionary().tokenizer()
        for morpheme in _tokenizer.tokenize(text, SplitMode.A):
            # NFKC can expand one source character into several morphemes.
            # Only the first has a selectable range in the original subtitle.
            if morpheme.begin() == morpheme.end():
                continue
            surface, lemma = morpheme.surface(), morpheme.dictionary_form()
            pos = morpheme.part_of_speech()
            reading = morpheme.reading_form()
            lemma_reading = (morpheme.dictionary_form_morpheme().reading_form()
                             if surface != lemma and pos[0] in {"動詞", "形容詞"} else reading)
            tokens.append({
                "surface": surface,
                "start": offsets[morpheme.begin()],
                "end": offsets[morpheme.end()],
                "dict": lemma,
                "norm": morpheme.normalized_form(),
                "reading": reading,
                "lemma_reading": lemma_reading,
                "pos": pos[:2],
                "pos_full": pos,
            })
    for index, token in enumerate(tokens):
        earlier = _neighbors(tokens, index, -1)
        later = _neighbors(tokens, index, 1)
        token["role"] = lexical_role(token, next(earlier, None), next(earlier, None),
                                     next(later, None), next(later, None))
    return tuple(tokens)


def analysis_units(text: str) -> list[dict]:
    tokens = tokenize(text)
    units = [
        {
            "surface": token["surface"], "start": token["start"], "end": token["end"],
            "reading": token["reading"],
            "lemma": token["dict"], "normalized": token["norm"],
            "pos": token["pos_full"], "role": token["role"],
            "variant": ORTHOGRAPHIC_VARIANTS.get(token["norm"]),
        }
        for token in tokens
    ]
    for token, unit in zip(tokens, units, strict=True):
        if unit["role"] not in {"lexical", "interjection", "nominal_function"}:
            continue
        equivalents = equivalent_spellings(unit["surface"], unit["lemma"], unit["normalized"],
                                          token["lemma_reading"], unit["pos"][:5])
        if equivalents:
            unit["equivalents"] = list(equivalents)
            if unit["surface"] != unit["lemma"]:
                unit["equivalentReading"] = token["lemma_reading"]
    discard_unindexed_variant_aliases(units)
    return units


@lru_cache(maxsize=2000)
def analyze(text: str) -> dict:
    units = analysis_units(text)
    spans = build_spans(units)
    for span in spans:
        span["candidates"] = list(dict.fromkeys(form["key"] for form in span["forms"]))
    for unit in units:
        unit["content"] = unit["role"] == "lexical"
    return {"tokens": units, "spans": spans}
