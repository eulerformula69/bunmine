"""Read-only what-if coverage for ranked mining candidates."""
from copy import deepcopy

from backend.services.anki_readings import card_reading
from backend.services.mining_recommendations import (
    _recommendation_sources,
    collect_recommendations,
    recommendations_revision,
)
from backend.services.series_names import read_series_names
from backend.services.subtitle_analysis import VocabularyReportError, cached_cues, coverage_words
from backend.services.vocabulary_coverage import calculate_coverage
from backend.text_processing import normalize_key


def apply_mined_words(cues, statuses, readings, recommendations):
    """Mark only the lexical match for each chosen target as known."""
    chosen = set()
    for rec in recommendations:
        chosen.add((normalize_key(rec["word"]), normalize_key(rec.get("reading") or "")))
    if not chosen:
        return 0
    applied = set()
    # Readings must be resolved from actual subtitle units, rather than a blanket
    # spelling status, so homographs with other readings remain unknown.
    for cue in cues:
        for unit in cue["tokens"]:
            key = normalize_key(unit.get("lemma") or unit.get("surface") or "")
            reading = normalize_key(unit.get("reading") or "")
            if (key, reading) not in chosen:
                continue
            # Reuse the same reading resolution the coverage matcher uses.
            matching_reading = card_reading(unit, key)
            if matching_reading:
                readings.setdefault(key, {})[matching_reading] = "young"
            else:
                statuses[key] = "young"
            applied.add((key, reading))
    return len(applied)


def simulate_mining(settings, series_id, payload):
    count = payload.get("count", 20)
    max_unknown = payload.get("maxUnknown", 5)
    min_score = payload.get("minScore", 0)
    min_q = payload.get("minQ", 0)
    if type(count) is not int or count < 1 or count > 10000:
        raise VocabularyReportError("Invalid mining word count")
    if type(max_unknown) is not int or max_unknown not in (1, 2, 3, 5):
        raise VocabularyReportError("Invalid unknown word limit")
    if any(type(v) not in (int, float) or not 0 <= v <= 100 for v in (min_score, min_q)):
        raise VocabularyReportError("Invalid score filters")
    recommendations = collect_recommendations(settings, series_id, mode="tools")
    _, _, files = _recommendation_sources(settings, series_id)
    words = coverage_words(settings)
    cues = list(cached_cues(settings, files))
    names = read_series_names(settings, series_id)
    before = calculate_coverage(cues, *words, ignored_names=names)["total"]
    eligible = [r for r in recommendations["recommendations"]
                if r["unknownCount"] <= max_unknown and r["score"] >= min_score and r["Q"] >= min_q]
    chosen = []
    seen = set()
    for recommendation in eligible:
        target = recommendation["targetId"]
        if target in seen:
            continue
        seen.add(target)
        chosen.append(recommendation)
        if len(chosen) >= count:
            break
    statuses, readings = deepcopy(words)
    applied = apply_mined_words(cues, statuses, readings, chosen)
    after = calculate_coverage(cues, statuses, readings, ignored_names=names)["total"]
    if recommendations["revision"] != recommendations_revision(settings, series_id)["revision"]:
        raise VocabularyReportError("Recommendations are stale; refresh before simulation")
    return {"ok": True, "before": before, "after": after,
            "selectedCount": len(chosen), "appliedCount": applied,
            "availableCount": len({r["targetId"] for r in eligible}),
            "selectedWords": [r["word"] for r in chosen]}
