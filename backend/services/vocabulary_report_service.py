import contextlib
import hashlib
import json
from ntpath import basename
from pathlib import Path

from backend.services.anki_highlight_store import write_json_atomic
from backend.services.vocabulary_context import load_context
from backend.services.subtitle_analysis import (
    VocabularyReportError as VocabularyReportError,
    coverage_input_revision,
    scoped_sources,
)
from backend.settings import Settings


def _coverage_sources(settings: Settings, series_id: int):
    return scoped_sources(settings, series_id, legacy_order=True)


def _report_revision(context) -> str:
    ids = [file.get("trackId") for file in context.files]
    return hashlib.sha256(json.dumps([context.revision, ids]).encode()).hexdigest()


def coverage_revision(settings: Settings, series_id: int) -> dict:
    _, eligible, files = _coverage_sources(settings, series_id)
    context = load_context(settings, series_id, eligible, files)
    return {"ok": True, "revision": _report_revision(context), "snapshotUpdatedAt": context.snapshot.get("updatedAt")}


def _coverage_result_path(settings: Settings, series_id: int) -> Path:
    scope = f"coverage-result-v2:{settings.library_db_path}:{series_id}"
    key = hashlib.sha256(scope.encode("utf-8")).hexdigest()
    return settings.data_dir / "coverage-result-cache" / f"{key}.json"


def cached_coverage_result(settings: Settings, series_id: int, *, current: dict | None = None) -> dict | None:
    """Return a validated persisted aggregate, never a partial or stale result."""
    cache = _coverage_result_path(settings, series_id)
    if not cache.is_file():
        return None
    if current is None:
        current = coverage_revision(settings, series_id)
    try:
        saved = json.loads(cache.read_text(encoding="utf-8"))
        if (isinstance(saved, dict) and saved.get("ok") is True
                and saved.get("seriesId") == series_id and saved.get("revision") == current["revision"]
                and saved.get("analysisRevision") and saved.get("sourceRevision")
                and isinstance(saved.get("sourceTracks"), list)
                and isinstance(saved.get("analyzedEpisodeCount"), int)
                and isinstance(saved.get("total"), dict)
                and isinstance(saved.get("episodes"), list)
                and isinstance(saved.get("unique"), list)):
            return {**saved, "snapshotUpdatedAt": current["snapshotUpdatedAt"], "cached": True}
    except (OSError, ValueError, TypeError, AttributeError, UnicodeError):
        pass
    return None


def collect_coverage_cues(settings: Settings, series_id: int) -> dict:
    series, eligible, files = _coverage_sources(settings, series_id)
    context = load_context(settings, series_id, eligible, files)
    revision = _report_revision(context)
    source = coverage_input_revision(eligible, files, {}, context.names)
    summary = context.coverage(context.cues())
    current = coverage_revision(settings, series_id)
    if revision != current["revision"]:
        raise VocabularyReportError("Subtitles or vocabulary changed during analysis; please refresh")

    analyzed = {episode_id for episode_id, totals in summary["episodes"] if totals["total"]}
    files_by_episode = {file["episodeId"]: file for file in files}
    source_tracks = []
    for episode_id in eligible:
        file = files_by_episode.get(episode_id)
        source_tracks.append({
            "episodeId": episode_id,
            "trackId": file.get("trackId") if file else None,
            "filename": basename(file["path"]) if file else None,
            "analysisStatus": ("analyzed" if episode_id in analyzed else "no_tokens") if file else "no_text",
        })
    result = {
        "ok": True, "seriesId": series_id, "title": series["title"],
        "episodeCount": len(eligible), "subtitleEpisodeCount": len(files),
        "analyzedEpisodeCount": len(analyzed), "sourceTracks": source_tracks,
        "snapshotUpdatedAt": current["snapshotUpdatedAt"],
        **summary, "revision": revision, "analysisRevision": context.revision, "sourceRevision": source,
    }
    # The result remains usable even on read-only storage.
    with contextlib.suppress(OSError):
        write_json_atomic(_coverage_result_path(settings, series_id), result, compact=True)
    return {**result, "cached": False}
