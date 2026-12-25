"""Bounded, process-local reuse of read-only analysis inputs and cue results."""
import hashlib
import json
import marshal
from collections import OrderedDict
from threading import Lock

from backend.services.vocabulary_coverage import analyze_cue

_lock = Lock()
_matches = OrderedDict()
_MAX_MATCHES = 24576


class _CachedTokens(list):
    """Read-only tokens from one validated morphology file."""

    __slots__ = ("source",)


class JsonCache:
    """Bound by encoded size. Recheck content even if the timestamp did not change."""

    def __init__(self, megabytes, *, morphology=False):
        self.morphology = morphology
        self.limit = megabytes * 1024 * 1024
        self.size = 0
        self.files = OrderedDict()
        self.lock = Lock()

    def read(self, path):
        data = path.read_bytes()
        key = hashlib.sha256(data).digest()
        with self.lock:
            if key in self.files:
                self.files.move_to_end(key)
                return self.files[key][1]
        rows = json.loads(data)
        if self.morphology and isinstance(rows, list):
            for index, row in enumerate(rows):
                if not isinstance(row, dict) or not isinstance(row.get("tokens"), list):
                    raise ValueError("Invalid cached cue")
                tokens = _CachedTokens(row["tokens"])
                tokens.source = (key, index)
                row["tokens"] = tokens
        size = len(data)
        if size <= self.limit:
            with self.lock:
                if key not in self.files:
                    while self.size + size > self.limit:
                        _, (length, _) = self.files.popitem(last=False)
                        self.size -= length
                    self.files[key] = size, rows
                    self.size += size
        return rows


_morphology = JsonCache(56, morphology=True)
_quality = JsonCache(40)


def read_morphology(path):
    rows = _morphology.read(path)
    if not isinstance(rows, list):
        raise ValueError("Invalid cache")
    return rows


def read_quality(path):
    # Ranking adds entries but never modifies an existing score or token list.
    bundle = _quality.read(path)
    return dict(bundle) if isinstance(bundle, dict) else {}


def reuse_analysis(sentence, units, statuses, readings, ignored_names, *, dependencies=None):
    """Reuse only when every possible match still has the same status and readings."""
    if len(units) > 80 or len(sentence) > 512 or len(ignored_names) > 128:
        return analyze_cue(sentence, units, statuses, readings, ignored_names, dependencies=dependencies)
    # File digest and row number identify all token fields, including offsets and POS.
    source = units.source if isinstance(units, _CachedTokens) else hashlib.sha256(marshal.dumps(units, 2)).digest()
    key = sentence, source, tuple(ignored_names)
    with _lock:
        entry = _matches.get(key)
        if entry:
            _matches.move_to_end(key)
    if entry:
        inputs, result = entry
        if all(statuses.get(k) == status and readings.get(k) == variants
               for k, status, variants in inputs):
            if dependencies is not None:
                dependencies.update(k for k, _, _ in inputs)
            return result
    keys = set()
    result = analyze_cue(sentence, units, statuses, readings, ignored_names, dependencies=keys)
    if dependencies is not None:
        dependencies.update(keys)
    inputs = [(k, statuses.get(k), dict(readings[k]) if k in readings else None) for k in keys]
    with _lock:
        _matches[key] = inputs, result
        _matches.move_to_end(key)
        if len(_matches) > _MAX_MATCHES:
            _matches.popitem(last=False)
    return result
