"""Read-only what-if coverage for ranked mining candidates."""
from copy import deepcopy

from backend.services.job_service import check_cancelled
from backend.services.anki_readings import card_reading
from backend.services.mining_recommendations import (
    StaleRecommendationsError,
    _recommendation_sources,
    collect_recommendations,
    recommendations_revision,
    tools_recommendation_filters,
)
from backend.services.vocabulary_context import load_context
from backend.services.subtitle_analysis import VocabularyReportError, validate_episode_ids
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
        check_cancelled()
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
    if type(count) is not int or count < 1 or count > 10000:
        raise VocabularyReportError("Invalid mining word count")
    filters = tools_recommendation_filters(payload)
    expected_revision = payload.get("expectedRevision")
    if "expectedRevision" in payload and (not isinstance(expected_revision, str) or not expected_revision):
        raise VocabularyReportError("Invalid recommendations revision")
    ids = validate_episode_ids(payload["episodeIds"]) if "episodeIds" in payload else None
    series, eligible_ids, files = _recommendation_sources(settings, series_id, ids)
    context = load_context(settings, series_id, eligible_ids, files)
    recommendations = collect_recommendations(
        settings, series_id, mode="tools", episode_ids=ids, source_context=(series, context),
        expected_revision=expected_revision, **filters,
    )
    cues = list(context.cues())
    chosen = [group["best"] for group in recommendations["groups"][:count]]
    statuses, readings = deepcopy(context.words)
    applied = apply_mined_words(cues, statuses, readings, chosen)
    result = context.simulate(cues, statuses, readings, with_scope=True)
    if recommendations["revision"] != recommendations_revision(settings, series_id, ids)["revision"]:
        raise StaleRecommendationsError()
    return {**result,
            "selectedCount": len(chosen), "appliedCount": applied,
            "availableCount": recommendations["uniqueTargets"],
            "revision": recommendations["revision"],
            "selectedTargets": [{k: r[k] for k in ("targetId", "word", "reading")} for r in chosen],
            "selectedWords": [r["word"] for r in chosen]}
