"""Dictionary-backed spelling equivalents, disambiguated by reading and POS."""
from collections import defaultdict
from functools import lru_cache
from pathlib import Path
from threading import Lock

import sudachidict_core
from sudachipy import Dictionary

from backend.text_processing import normalize_key


_lock = Lock()
_dictionary = None
_variants = None
_LEXICAL_POS = {"名詞", "副詞", "形状詞", "連体詞", "動詞", "形容詞", "感動詞", "代名詞"}
SYSTEM_DICT = Path(sudachidict_core.__file__).parent / "resources" / "system.dic"


def get_dictionary():
    global _dictionary
    with _lock:
        if _dictionary is None:
            _dictionary = Dictionary(dict=str(SYSTEM_DICT))
        return _dictionary


def _identity(morpheme):
    return (morpheme.normalized_form(), morpheme.reading_form(), morpheme.part_of_speech()[:5])


def _index():
    global _variants
    dictionary = get_dictionary()
    with _lock:
        if _variants is None:
            groups = defaultdict(set)
            for entry in dictionary.entries():
                surface = entry.surface()
                if surface == entry.normalized_form() or surface != entry.dictionary_form():
                    continue
                identity = _identity(entry)
                if identity[2][0] in _LEXICAL_POS:
                    groups[identity].add(surface)
            _variants = groups
        return dictionary, _variants


@lru_cache(maxsize=16000)
def equivalent_spellings(surface, lemma, canonical, reading, pos):
    if surface != lemma or pos[0] not in _LEXICAL_POS:
        return ()
    dictionary, variants = _index()
    identity = (canonical, reading, pos)
    candidates = variants.get(identity)
    if not candidates:
        return ()
    # A card without reading/POS metadata must not become an alias of an
    # ambiguous spelling. Check all dictionary interpretations of each form.
    safe = {normalize_key(word) for word in candidates | {canonical, surface}
            if {_identity(entry) for entry in dictionary.lookup(word)} == {identity}}
    return tuple(sorted(safe)) if len(safe) > 1 and normalize_key(surface) in safe else ()
