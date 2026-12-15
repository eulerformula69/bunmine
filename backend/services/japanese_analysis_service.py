import threading
from functools import lru_cache

from sudachipy import Dictionary, SplitMode

from backend.text_processing import normalize_key

MAX_PHRASE_TOKENS = 8
ORTHOGRAPHIC_VARIANTS = {"有り難う": "有難う"}
CHAIN_PARTICLES = {"て", "で", "たら", "ても", "でも", "ば"}
CONTENT_POS = {"名詞", "動詞", "形容詞", "形状詞", "副詞", "連体詞"}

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


def _is_tail(token: dict) -> bool:
    pos, detail = token["pos"]
    return (
        token["role"] == "auxiliary"
        or (pos == "助詞" and token["surface"] in CHAIN_PARTICLES)
        or (pos == "接尾辞" and detail == "動詞的")
    )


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
            _tokenizer = Dictionary().tokenizer()
        for morpheme in _tokenizer.tokenize(text, SplitMode.A):
            tokens.append({
                "surface": morpheme.surface(),
                "start": offsets[morpheme.begin()],
                "end": offsets[morpheme.end()],
                "dict": morpheme.dictionary_form(),
                "norm": morpheme.normalized_form(),
                "reading": morpheme.reading_form(),
                "pos": morpheme.part_of_speech()[:2],
                "pos_full": morpheme.part_of_speech(),
            })
    for index, token in enumerate(tokens):
        earlier = _neighbors(tokens, index, -1)
        later = _neighbors(tokens, index, 1)
        token["role"] = lexical_role(token, next(earlier, None), next(earlier, None),
                                     next(later, None), next(later, None))
    return tuple(tokens)


def _chain_end(tokens: tuple[dict, ...], index: int) -> int:
    end = index
    while (end + 1 < len(tokens)
           and tokens[end]["end"] == tokens[end + 1]["start"]
           and _is_tail(tokens[end + 1])):
        end += 1
    return end


def _make_span(tokens: tuple[dict, ...], start: int, end: int, candidates: list[str]) -> dict:
    return {"start": tokens[start]["start"], "end": tokens[end]["end"], "candidates": candidates}


def _phrase_spans(tokens: tuple[dict, ...]):
    for start in range(len(tokens)):
        prefix = ""
        for end in range(start, min(len(tokens), start + MAX_PHRASE_TOKENS)):
            token = tokens[end]
            pos, surface = token["pos"][0], token["surface"]
            if not surface.strip() or (end > start and tokens[end - 1]["end"] != token["start"]):
                break
            if end > start:
                exact = candidate_keys(prefix + surface)
                chain_end = _chain_end(tokens, end) if pos == "動詞" else end
                inflected = []
                if pos in {"動詞", "形容詞"}:
                    inflected = candidate_keys(prefix + token["dict"], prefix + token["norm"])
                if chain_end > end:
                    yield _make_span(tokens, start, chain_end, inflected)
                else:
                    exact = list(dict.fromkeys(exact + inflected))
                if exact:
                    yield _make_span(tokens, start, end, exact)
            prefix += surface


def analysis_units(text: str) -> list[dict]:
    return [
        {
            "surface": token["surface"], "start": token["start"], "end": token["end"],
            "reading": token["reading"],
            "lemma": token["dict"], "normalized": token["norm"],
            "pos": token["pos_full"], "role": token["role"],
            "variant": ORTHOGRAPHIC_VARIANTS.get(token["norm"]),
        }
        for token in tokenize(text)
    ]


@lru_cache(maxsize=2000)
def analyze(text: str) -> dict:
    tokens = tokenize(text)
    spans = []
    for index, token in enumerate(tokens):
        pos, surface = token["pos"][0], token["surface"]
        candidates = token_candidates(token)
        if pos != "助詞" or len(surface) > 1:
            spans.append(_make_span(tokens, index, index, candidates))
        if pos == "動詞" and (end := _chain_end(tokens, index)) > index:
            full = "".join(tail["surface"] for tail in tokens[index:end + 1])
            spans.append(_make_span(tokens, index, end, list(dict.fromkeys(candidates + candidate_keys(full)))))
    spans.extend(_phrase_spans(tokens))
    units = analysis_units(text)
    for unit in units:
        unit["content"] = unit["role"] == "lexical"
    return {"tokens": units, "spans": spans}
