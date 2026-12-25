import contextlib
import json
import hashlib
from pathlib import Path

from backend.services.anki_highlight_store import write_json_atomic
from backend.services.vocabulary_context import load_context
from backend.services.subtitle_analysis import (
    VocabularyReportError as VocabularyReportError,
    coverage_input_revision,
    coverage_sources as _coverage_sources,
)
from backend.settings import Settings


def coverage_revision(settings: Settings, series_id: int) -> dict:
    _, eligible, files = _coverage_sources(settings, series_id)
    return {"ok": True, "revision": load_context(settings, series_id, eligible, files).revision}


def _coverage_result_path(settings: Settings, series_id: int) -> Path:
    scope = f"coverage-result-v1:{settings.library_db_path}:{series_id}"
    key = hashlib.sha256(scope.encode("utf-8")).hexdigest()
    return settings.data_dir / "coverage-result-cache" / f"{key}.json"


def cached_coverage_result(settings: Settings, series_id: int, *, revision: str | None = None) -> dict | None:
    """Return a validated persisted aggregate, never a partial or stale result."""
    cache = _coverage_result_path(settings, series_id)
    if not cache.is_file():
        return None
    if revision is None:
        revision = coverage_revision(settings, series_id)["revision"]
    try:
        saved = json.loads(cache.read_text(encoding="utf-8"))
        if (isinstance(saved, dict) and saved.get("ok") is True
                and saved.get("seriesId") == series_id and saved.get("revision") == revision
                and saved.get("sourceRevision")
                and isinstance(saved.get("total"), dict)
                and isinstance(saved.get("episodes"), list)
                and isinstance(saved.get("unique"), list)):
            return {**saved, "cached": True}
    except (OSError, ValueError, TypeError, AttributeError, UnicodeError):
        pass
    return None


def collect_coverage_cues(settings: Settings, series_id: int) -> dict:
    series, eligible, files = _coverage_sources(settings, series_id)
    context = load_context(settings, series_id, eligible, files)
    revision = context.revision
    source = coverage_input_revision(eligible, files, {}, context.names)
    summary = context.coverage(context.cues())
    if revision != coverage_revision(settings, series_id)["revision"]:
        raise VocabularyReportError("Subtitles or vocabulary changed during analysis; please refresh")
    result = {
        "ok": True, "seriesId": series_id, "title": series["title"],
        "episodeCount": len(eligible), "subtitleEpisodeCount": len(files),
        **summary, "revision": revision, "sourceRevision": source,
    }
    # The result remains usable even on read-only storage.
    with contextlib.suppress(OSError):
        write_json_atomic(_coverage_result_path(settings, series_id), result, compact=True)
    return {**result, "cached": False}
