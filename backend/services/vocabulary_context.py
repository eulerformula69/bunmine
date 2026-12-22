"""Inputs shared by coverage, recommendations, preparation and both simulations."""
from dataclasses import dataclass
from functools import cached_property
from threading import Lock

from backend.services.anki_highlight_store import read_analysis_snapshot
from backend.services.series_names import read_series_names
from backend.services.subtitle_analysis import cached_cues, coverage_input_revision, coverage_words
from backend.services.vocabulary_coverage import calculate_coverage

_totals = {}
_lock = Lock()


@dataclass
class VocabularyContext:
    settings: object
    eligible: object
    files: list
    snapshot: dict
    words: tuple
    names: list

    @cached_property
    def revision(self):
        return coverage_input_revision(self.eligible, self.files, self.words, self.names)

    def cues(self):
        return cached_cues(self.settings, self.files)

    def coverage(self, cues):
        revision = self.revision
        result = calculate_coverage(cues, *self.words, ignored_names=self.names)
        with _lock:
            if len(_totals) >= 16:
                _totals.pop(next(iter(_totals)))
            _totals[revision] = result["total"]
        return result

    def simulate(self, cues, statuses, readings):
        revision = self.revision
        with _lock:
            before = _totals.get(revision)
        if before is None:
            before = self.coverage(cues)["total"]
        after = calculate_coverage(cues, statuses, readings, ignored_names=self.names)["total"]
        return {"ok": True, "before": before, "after": after}


def load_context(settings, series_id, eligible, files):
    snapshot = read_analysis_snapshot(settings)
    return VocabularyContext(settings, eligible, files, snapshot, coverage_words(settings, known_data=snapshot),
                             read_series_names(settings, series_id))
