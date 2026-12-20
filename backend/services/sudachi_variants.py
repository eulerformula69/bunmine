"""Dictionary-backed spelling equivalents, disambiguated by reading and POS."""
import json
import logging
import os
import re
import tempfile
import unicodedata
from collections import defaultdict
from contextlib import suppress
from functools import lru_cache
from hashlib import file_digest, sha256
from importlib.metadata import version
from itertools import pairwise
from pathlib import Path
from threading import Lock

import sudachidict_core
from sudachipy import Dictionary

from backend.text_processing import normalize_key


_lock = Lock()
_dictionary = None
_variants = None
_normalized_spellings = None
_variant_surfaces = None
_max_variant_length = 0
_LEXICAL_POS = {"名詞", "副詞", "形状詞", "連体詞", "動詞", "形容詞", "感動詞", "代名詞"}
_NORMALIZED_CHAR = re.compile(r"[ァ-ヶ\s<]")
_KANA_ONLY = re.compile(r"[ぁ-ゖーゝゞ]+")
SYSTEM_DICT = Path(sudachidict_core.__file__).parent / "resources" / "system.dic"


def get_dictionary():
    global _dictionary
    with _lock:
        if _dictionary is None:
            _dictionary = Dictionary(dict=str(SYSTEM_DICT))
        return _dictionary


def _identity(morpheme):
    return (morpheme.normalized_form(), morpheme.reading_form(), morpheme.part_of_speech()[:5])


_logger = logging.getLogger(__name__)


def _index_cache_path():
    # Include the dictionary bytes and both sources that define index semantics.
    with SYSTEM_DICT.open("rb") as stream:
        digest = file_digest(stream, "sha256").hexdigest()
    key = sha256()
    for value in (digest, version("sudachipy"), unicodedata.unidata_version):
        key.update(value.encode("utf-8"))
        key.update(b"\\0")
    key.update(Path(__file__).read_bytes())
    key.update((Path(__file__).resolve().parents[1] / "text_processing.py").read_bytes())
    return Path(__file__).resolve().parents[2] / "tmp" / f"sudachi-variants-{key.hexdigest()}.json"


def _load_index_cache(path):
    try:
        groups, spellings = json.loads(path.read_text(encoding="utf-8"))
        return (
            {(canonical, reading, tuple(pos)): set(words) for canonical, reading, pos, words in groups},
            {key: set(words) for key, words in spellings},
        )
    except (OSError, ValueError, TypeError):
        return None


def _save_index_cache(path, groups, spellings):
    temporary = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent, delete=False,
        ) as stream:
            temporary = Path(stream.name)
            json.dump(
                ([(canonical, reading, pos, sorted(words))
                  for (canonical, reading, pos), words in groups.items()],
                 [(key, sorted(words)) for key, words in spellings.items()]),
                stream, ensure_ascii=False, separators=(",", ":"),
            )
        os.replace(temporary, path)
    except OSError:
        _logger.debug("Could not save Sudachi variant index", exc_info=True)
    finally:
        if temporary is not None:
            with suppress(OSError):
                temporary.unlink(missing_ok=True)


def _index():
    global _variants, _normalized_spellings, _variant_surfaces, _max_variant_length
    dictionary = get_dictionary()
    with _lock:
        if _variants is None:
            try:
                cache_path = _index_cache_path()
            except OSError:
                cache_path = None
            cached = _load_index_cache(cache_path) if cache_path is not None else None
            if cached is not None:
                groups, spellings = cached
            else:
                groups = defaultdict(set)
                spellings = defaultdict(set)
                for entry in dictionary.entries():
                    surface = entry.surface()
                    if _NORMALIZED_CHAR.search(surface) or not unicodedata.is_normalized("NFKC", surface):
                        key = normalize_key(surface)
                        if key != surface:
                            spellings[key].add(surface)
                    if surface == entry.normalized_form() or surface != entry.dictionary_form():
                        continue
                    identity = _identity(entry)
                    if identity[2][0] in _LEXICAL_POS:
                        groups[identity].add(surface)
                if cache_path is not None:
                    _save_index_cache(cache_path, groups, spellings)
            variant_surfaces = {word for words in groups.values() for word in words if len(word) > 1}
            max_variant_length = max(map(len, variant_surfaces), default=0)
            _normalized_spellings = spellings
            _variant_surfaces = variant_surfaces
            _max_variant_length = max_variant_length
            _variants = groups
        return dictionary, _variants, _normalized_spellings


def _safe_key(dictionary, spellings, word, identity):
    key = normalize_key(word)
    if {_identity(entry) for entry in dictionary.lookup(word)} != {identity}:
        return False
    # The Anki index folds katakana into hiragana. Other spellings that share
    # this lookup key must not introduce a second dictionary interpretation.
    for form in spellings.get(key, set()) | {key}:
        identities = {_identity(entry) for entry in dictionary.lookup(form)}
        if identities and identities != {identity}:
            return False
    return True


def _kanji_signature(word):
    characters = []
    for char in word:
        if char in {"々", "〻"} and characters:
            characters.append(characters[-1])
        elif unicodedata.name(char, "").startswith(("CJK UNIFIED IDEOGRAPH", "CJK COMPATIBILITY IDEOGRAPH")):
            characters.append(char)
    return "".join(characters)


def _is_subsequence(shorter, longer):
    remaining = iter(longer)
    return all(char in remaining for char in shorter)


def _dictionary_form_id(entry):
    lemma = entry.dictionary_form_morpheme()
    return lemma.dictionary_id(), lemma.word_id()


def _normalized_lemma_ids(dictionary, spellings, word):
    key = normalize_key(word)
    return {_dictionary_form_id(entry.normalized_form_morpheme())
            for form in spellings.get(key, set()) | {word, key} for entry in dictionary.lookup(form)}


def _kana_lemma_spellings(dictionary, spellings, canonical, safe, lemma):
    if lemma not in safe or canonical not in safe:
        return set()
    # Distinct homonyms can have the same normalized text, reading and POS.
    # Follow dictionary-form references and require one shared kana lemma.
    roots = _normalized_lemma_ids(dictionary, spellings, canonical)
    canonical_roots = {_dictionary_form_id(entry) for entry in dictionary.lookup(canonical)}
    if len(roots) != 1 or roots != canonical_roots:
        return set()
    return {word for word in safe if _normalized_lemma_ids(dictionary, spellings, word) == roots}


def _compatible_spellings(dictionary, candidates, safe, surface, pos):
    signatures = {_kanji_signature(word) for word in candidates} - {""}
    ordered = sorted(signatures, key=lambda value: (len(value), value))
    if all(_is_subsequence(left, right) for left, right in pairwise(ordered)):
        return safe
    # Sudachi also normalizes words with distinct kanji and meanings, such as
    # 揚げる and 挙げる. Do not share statuses across such written forms.
    signature = _kanji_signature(surface)
    if signature:
        return {word for word in safe if _kanji_signature(word) == signature}

    # A kana-only non-inflecting word can have different kanji spellings
    # (ますます, 益々, 増々). Require one shared synonym group.
    if pos[0] in {"動詞", "形容詞"}:
        return set()
    groups = {tuple(entry.synonym_group_ids()) for word in safe for entry in dictionary.lookup(word)}
    if len(groups) == 1 and len(next(iter(groups))) == 1:
        return safe
    return set()


@lru_cache(maxsize=16000)
def equivalent_spellings(surface, lemma, canonical, reading, pos):
    inflected = surface != lemma
    kana_lemma = bool(_KANA_ONLY.fullmatch(normalize_key(canonical)))
    if pos[0] not in _LEXICAL_POS:
        return ()
    if inflected and (pos[0] not in {"動詞", "形容詞"} or not kana_lemma):
        return ()
    dictionary, variants, spellings = _index()
    identity = (canonical, reading, pos)
    candidates = variants.get(identity)
    if not candidates:
        return ()
    # A card without reading/POS metadata must not become an alias of an
    # ambiguous spelling. Check all dictionary interpretations of each form.
    candidates = candidates | {canonical, lemma}
    safe_raw = {word for word in candidates if _safe_key(dictionary, spellings, word, identity)}
    if kana_lemma:
        compatible = _kana_lemma_spellings(dictionary, spellings, canonical, safe_raw, lemma)
    else:
        compatible = _compatible_spellings(dictionary, candidates, safe_raw, surface, pos)
    safe = {normalize_key(word) for word in compatible}
    return tuple(sorted(safe)) if len(safe) > 1 and normalize_key(lemma) in safe else ()


def discard_unindexed_variant_aliases(units):
    if len(units) < 2 or not any(unit.get("equivalents") for unit in units):
        return
    dictionary, _, _ = _index()
    for first, head in enumerate(units):
        word = head["surface"]
        has_alias = bool(head.get("equivalents"))
        for last in range(first + 1, len(units)):
            unit = units[last]
            if units[last - 1]["end"] != unit["start"]:
                break
            word += unit["surface"]
            if len(word) > _max_variant_length:
                break
            has_alias = has_alias or bool(unit.get("equivalents"))
            # Sudachi can split an unindexed historical spelling into unrelated
            # words (抑へる -> 抑 + へる). Do not add aliases to those fragments.
            if has_alias and word in _variant_surfaces and not dictionary.lookup(word):
                for part in units[first:last + 1]:
                    part.pop("equivalents", None)
                    part.pop("equivalentReading", None)
