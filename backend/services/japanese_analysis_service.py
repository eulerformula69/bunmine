import threading
from functools import lru_cache

from sudachipy import Dictionary, SplitMode

from backend.text_processing import normalize_key

MAX_PHRASE_TOKENS = 8
ORTHOGRAPHIC_VARIANTS = {"有り難う": "有難う"}
CHAIN_PARTICLES = {"て", "で", "たら", "ても", "でも", "ば"}
CHAIN_TAIL_VERBS = {"しまう", "ちゃう", "いる", "ある", "くれる", "もらう", "くださる",
                    "仕舞う", "居る", "有る", "貰う", "呉れる", "下さる"}
CONTENT_POS = {"名詞", "動詞", "形容詞", "形状詞", "副詞", "感動詞", "連体詞"}
STOP_LEMMAS = {"する", "いる", "ある", "なる", "できる", "いく", "くる", "こと", "もの", "ん", "よう", "ため", "そう"}

_tokenizer_lock = threading.Lock()
_tokenizer = None


def _is_tail(token: dict) -> bool:
    pos, detail = token["pos"]
    return (
        pos == "助動詞"
        or (pos == "助詞" and token["surface"] in CHAIN_PARTICLES)
        or (pos == "動詞" and token["dict"] in CHAIN_TAIL_VERBS and detail == "非自立可能")
        or (pos == "形容詞" and detail == "非自立可能" and token["dict"] == "ない")
        or (pos == "接尾辞" and detail == "動詞的")
    )


def _is_content(token: dict) -> bool:
    pos, detail = token["pos"]
    return (pos in CONTENT_POS and detail not in {"数詞", "助数詞", "代名詞"}
            and not _is_tail(token) and token["dict"] not in STOP_LEMMAS)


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
            })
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
    return {
        "tokens": [
            {
                "surface": token["surface"], "start": token["start"], "end": token["end"],
                "reading": token["reading"], "content": _is_content(token),
            }
            for token in tokens
        ],
        "spans": spans,
    }
