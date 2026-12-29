"""Inputs shared by coverage, recommendations, preparation and both simulations."""
from dataclasses import dataclass
from functools import cached_property
from threading import Lock

from backend.services.analysis_memory import reuse_analysis
from backend.services.job_service import check_cancelled
from backend.services.anki_highlight_store import read_analysis_snapshot
from backend.services.series_names import read_series_names
from backend.services.subtitle_analysis import cached_cues, coverage_input_revision, coverage_words
from backend.services.vocabulary_coverage import analyze_cue, calculate_coverage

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

    @property
    def scope_metadata(self):
        return {"episodeIds": list(self.eligible), "episodeCount": len(self.eligible),
                "subtitleEpisodeCount": len(self.files)}

    def cues(self):
        return cached_cues(self.settings, self.files)

    def coverage(self, cues):
        result, _ = self._analyze(cues)
        return result

    def _analyze(self, cues):
        revision = self.revision
        baseline = []
        result = calculate_coverage(cues, *self.words, ignored_names=self.names,
                                    baseline=baseline, analyze=reuse_analysis)
        with _lock:
            if revision not in _totals and len(_totals) >= 3:
                _totals.pop(next(iter(_totals)))
            _totals[revision] = result["total"], baseline
        return result, baseline

    def simulate(self, cues, statuses, readings, *, with_scope=False):
        revision = self.revision
        with _lock:
            cached = _totals.get(revision)
        if cached is None or len(cached[1]) != len(cues):
            result, baseline = self._analyze(cues)
            before = result["total"]
        else:
            before, baseline = cached
        changed = {
            key for old, new in zip(self.words, (statuses, readings), strict=True)
            for key in old.keys() | new.keys() if old.get(key) != new.get(key)
        }
        after = {**before, "bins": before["bins"].copy()}
        # Eligibility depends only on the subtitle and exclusions, both in the revision.
        for cue, (keys, known, total) in zip(cues, baseline, strict=True):
            check_cancelled()
            if not total or keys.isdisjoint(changed):
                continue
            updated = analyze_cue(cue["sentence"], cue["tokens"], statuses, readings, self.names)
            after["known"] += updated["known"] - known
            after["bins"][min(5, total - known)] -= 1
            after["bins"][min(5, total - updated["known"])] += 1
        result = {"ok": True, "before": before, "after": after}
        if with_scope:
            analyzed = {cue["episodeId"] for cue, (_, _, total) in zip(cues, baseline, strict=True) if total}
            result.update(self.scope_metadata, analyzedEpisodeCount=len(analyzed))
        return result


def load_context(settings, series_id, eligible, files):
    snapshot = read_analysis_snapshot(settings)
    return VocabularyContext(settings, eligible, files, snapshot, coverage_words(settings, known_data=snapshot),
                             read_series_names(settings, series_id))
