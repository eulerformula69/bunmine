"""HTML field cleanup with explicit whitespace and entity rules."""

from functools import lru_cache
import html
import re
import unicodedata


def strip_html(value, *, replacement="", decode_entities=True, preserve_newlines=False):
    """Remove tags with the caller's existing text rules.

    Vocabulary reports replace block tags before this call and decode entities.
    Dedupe preserves newlines, so a tag match cannot span subtitle lines.
    Anki word fields replace tags with spaces and keep entities encoded.
    """
    pattern = r"</?[^>\n]+>" if preserve_newlines else r"<[^>]+>"
    text = re.sub(pattern, replacement, str(value or ""))
    return html.unescape(text) if decode_entities else text


_JS_WHITESPACE = re.compile(r"[\u0009-\u000d\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff]+")
_FIELD_SPLIT = re.compile(r"[;；、，,\r\n/／|｜]+")
_FIELD_ANNOTATIONS = re.compile(r"\[[^\]]*\]|\([^)]*\)|（[^）]*）")
_KATAKANA = re.compile(r"[ァ-ヶ]")


def normalize_key(value) -> str:
    raw = str(value or "")
    return _cached_key(raw) if len(raw) <= 128 else _normalize(raw)


def _normalize(raw):
    text = unicodedata.normalize("NFKC", raw)
    text = _JS_WHITESPACE.sub(" ", re.sub(r"<[^>]*>", " ", text)).strip(" ")
    return _KATAKANA.sub(lambda match: chr(ord(match[0]) - 0x60), text)


_cached_key = lru_cache(maxsize=32768)(_normalize)


def split_word_field(raw) -> list[str]:
    text = re.sub(r"<\s*br\s*/?>", "\n", str(raw or ""), flags=re.I)
    text = _FIELD_ANNOTATIONS.sub("", strip_html(text))
    parts = (" ".join(part.split()) for part in _FIELD_SPLIT.split(text))
    return list(dict.fromkeys(part for part in parts if part))
