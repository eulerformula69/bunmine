import contextlib
import json
import logging
import re
import tempfile
from io import BytesIO
from pathlib import Path
from time import monotonic
from unicodedata import normalize
from urllib.parse import urlencode
from uuid import uuid4
from flask import current_app, Blueprint, jsonify, request, send_file

from backend.api_response import error_response
from backend.http_client import get_json
from backend.services.job_service import get_job, start_job, completed_job
from backend.services.vocabulary_report_service import (
    VocabularyReportError,
    collect_coverage_cues,
    coverage_revision,
    cached_coverage_result,
    generate_vocabulary_report,
)
from backend.settings import current_settings
from backend.services.vocabulary_preparation import (
    collect_preparation, cached_preparation_result, preparation_revision, simulate_preparation,
)
from backend.services.mining_simulation import simulate_mining
from backend.services.anki_highlight_store import read_anki_highlight_settings, write_json_atomic
from backend.services.anki_word_sync_service import refresh_vocabulary
from backend.services.vocabulary_preparation_queue import (
    preview_reposition, apply_reposition, PREVIEW_ACTION, APPLY_ACTION,
)
from backend.services import anki_client

vocabulary_report_bp = Blueprint("vocabulary-report", __name__)


_JITEN_ANIME = 1
_JITEN_MEDIA_URL = "https://api.jiten.moe/api/media-deck"
_JITEN_TITLE_YEAR = re.compile(r" (?:\((?:19|20)[0-9]{2}\)|\[(?:19|20)[0-9]{2}\])$")
_JITEN_FIRST_SEASON = re.compile(r" (?:s0?1|season 0?1)$", re.IGNORECASE)
_jiten_cache = {}


def _jiten_title_key(title):
    return " ".join(normalize("NFKC", title).casefold().replace("’", "'").split())


def _jiten_titles(deck):
    aliases = deck.get("aliases")
    titles = [deck.get(field) for field in ("title", "originalTitle", "romajiTitle", "englishTitle")]
    if isinstance(aliases, list):
        titles.extend(aliases)
    return {_jiten_title_key(title) for title in titles if isinstance(title, str)}


def _match_jiten_anime(rows, key):
    anime = [row for row in rows if isinstance(row, dict) and row.get("mediaType") == _JITEN_ANIME]
    matches = [deck for deck in anime if key in _jiten_titles(deck)]
    if matches:
        return matches[0] if len(matches) == 1 else None

    # Some remakes include the year in every title. Keep that qualifier when
    # the caller provides it, and accept a yearless match only if it is unique.
    matches = [
        deck for deck in anime if any(_JITEN_TITLE_YEAR.sub("", title) == key for title in _jiten_titles(deck))
    ]
    if matches:
        return matches[0] if len(matches) == 1 else None

    # An English title before its subtitle can identify the original series.
    # Prefer it only when every other candidate extends that same full title.
    subtitled = {}
    for deck in anime:
        title = deck.get("englishTitle") or ""
        if isinstance(title, str):
            title = _jiten_title_key(title)
            if ":" in title and title.split(":", 1)[0].strip() == key:
                subtitled.setdefault(title, []).append(deck)
    if subtitled:
        shortest = min(subtitled, key=len)
        if len(subtitled[shortest]) == 1 and all(
            title == shortest or title.startswith(shortest + " ") for title in subtitled
        ):
            return subtitled[shortest][0]
    return None


def _search_jiten_anime(title):
    filters = urlencode({"titleFilter": title, "mediaType": _JITEN_ANIME})
    payload = get_json(f"{_JITEN_MEDIA_URL}/get-media-decks?{filters}", timeout=8, max_bytes=2000000)
    rows = payload.get("data", []) if isinstance(payload, dict) else payload
    if isinstance(rows, dict):
        rows = rows.get("decks", rows.get("items", []))
    return _match_jiten_anime(rows, _jiten_title_key(title)) if isinstance(rows, list) else None


@vocabulary_report_bp.get("/library/jiten")
def jiten_stats():
    title = request.args.get("title", "").strip()
    if not title or len(title) > 250:
        return jsonify({"status": "not_found"})
    title = " ".join(normalize("NFKC", title).split())
    key = _jiten_title_key(title)
    cached = _jiten_cache.get(key)
    if cached and monotonic() - cached[0] < 86400:
        return jsonify(cached[1])
    try:
        deck = _search_jiten_anime(title)
        if deck is None and (base_title := _JITEN_FIRST_SEASON.sub("", title)) != title:
            deck = _search_jiten_anime(base_title)
        result = {"status": "not_found"}
        if deck is not None:
            deck_id = deck.get("deckId") or deck.get("id")
            if isinstance(deck_id, int) and deck_id > 0:
                detail = get_json(f"{_JITEN_MEDIA_URL}/{deck_id}/detail", timeout=8, max_bytes=2000000)
                deck = detail.get("data", {}).get("mainDeck", deck)
            difficulty = deck.get("difficultyRaw")
            if difficulty is None:
                difficulty = deck.get("difficulty")
            result = {
                "status": "ok",
                "difficulty": difficulty,
                "uniqueWords": deck.get("uniqueWordCount"),
                "speechSpeed": deck.get("speechSpeed"),
            }
            if result["difficulty"] is None:
                return jsonify({"status": "unavailable"})
        if len(_jiten_cache) >= 256:
            _jiten_cache.pop(next(iter(_jiten_cache)))
        _jiten_cache[key] = (monotonic(), result)
        return jsonify(result)
    except (OSError, ValueError, TypeError, AttributeError):
        return jsonify({"status": "unavailable"})


@vocabulary_report_bp.get("/library/series/<int:series_id>/vocabulary-coverage/revision")
def get_coverage_revision(series_id):
    try:
        return jsonify(coverage_revision(current_settings(), series_id))
    except (VocabularyReportError, OSError) as error:
        return error_response(str(error), 409, "COVERAGE_SOURCE_UNAVAILABLE")


@vocabulary_report_bp.post("/library/series/<int:series_id>/vocabulary-coverage")
def start_vocabulary_coverage(series_id):
    settings = current_settings()
    try:
        cached = cached_coverage_result(settings, series_id)
        if cached is not None:
            return jsonify({"ok": True, "job": completed_job("vocabulary-coverage", cached)}), 202
    except (VocabularyReportError, OSError):
        pass  # Preserve the existing job-based error handling.

    def worker():
        try:
            return collect_coverage_cues(settings, series_id)
        except VocabularyReportError as error:
            return {"ok": False, "error": str(error)}

    return jsonify({"ok": True, "job": start_job("vocabulary-coverage", worker,
                                                  dedupe_key=f"{settings.library_db_path}:{series_id}")}), 202


@vocabulary_report_bp.post("/library/series/<int:series_id>/vocabulary-report")
def start_vocabulary_report(series_id):
    payload = request.get_json(silent=True) or {}
    settings = current_settings()
    try:
        # Validate cheap user errors before accepting a background job.
        if not payload.get("statuses"):
            raise VocabularyReportError("Select at least one status")
        if not any((payload.get("sheets") or {}).values()):
            raise VocabularyReportError("Select at least one sheet")
    except VocabularyReportError as error:
        return error_response(str(error), 400, "INVALID_REPORT_OPTIONS")

    def worker():
        stream, filename = generate_vocabulary_report(settings, series_id, payload)
        target = Path(tempfile.gettempdir()) / f"bunmine-{uuid4().hex}-{filename}"
        target.write_bytes(stream.getvalue())
        return {"ok": True, "filename": filename, "path": str(target)}

    job = start_job("vocabulary-report", worker)
    return jsonify({"ok": True, "job": job}), 202


@vocabulary_report_bp.get("/library/vocabulary-report/<job_id>/download")
def download_vocabulary_report(job_id):
    job = get_job(job_id)
    if not job or job.get("kind") != "vocabulary-report":
        return error_response("Report not found", 404, "REPORT_NOT_FOUND")
    if job.get("status") != "completed":
        return error_response("Report is not ready", 409, "REPORT_NOT_READY")
    result = job.get("result") or {}
    path = Path(result.get("path") or "")
    if not path.is_file():
        return error_response("Report expired", 410, "REPORT_EXPIRED")
    content = path.read_bytes()
    path.unlink(missing_ok=True)
    return send_file(
        BytesIO(content),
        as_attachment=True,
        download_name=result.get("filename"),
        mimetype="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    )


@vocabulary_report_bp.get("/library/vocabulary-preparation/performance")
def download_preparation_performance():
    path = current_settings().data_dir / "preparation-performance.json"
    if not path.is_file():
        return error_response("Run Preparation Refresh first", 404, "PERFORMANCE_NOT_FOUND")
    return current_app.response_class(path.read_text(encoding="utf-8"), mimetype="text/plain",
                                      headers={"Cache-Control": "no-store"})


@vocabulary_report_bp.get("/library/vocabulary-preparation/addon-status")
def vocabulary_preparation_addon_status():
    url = read_anki_highlight_settings(current_settings()).get("ankiUrl")
    if not url:
        return jsonify({"ok": True, "status": "disconnected"})
    try:
        capability = anki_client.request(url, "apiReflect",
                                         {"scopes": ["actions"], "actions": [PREVIEW_ACTION, APPLY_ACTION]})
        available = {PREVIEW_ACTION, APPLY_ACTION} <= set((capability or {}).get("actions", []))
        return jsonify({"ok": True, "status": "ready" if available else "unavailable"})
    except anki_client.AnkiConnectionError:
        return jsonify({"ok": True, "status": "disconnected"})
    except (RuntimeError, ValueError, OSError):
        return jsonify({"ok": True, "status": "unknown"})


@vocabulary_report_bp.get("/library/series/<int:series_id>/vocabulary-preparation/revision")
def get_preparation_revision(series_id):
    try:
        scope = {"start": int(request.args.get("start", 1)), "count": int(request.args.get("count", 0))}
        return jsonify(preparation_revision(current_settings(), series_id, scope))
    except (ValueError, RuntimeError, OSError) as error:
        return error_response(str(error), 409, "PREPARATION_SOURCE_UNAVAILABLE")


@vocabulary_report_bp.post("/library/series/<int:series_id>/mining-simulation")
def start_mining_simulation(series_id):
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict):
        return error_response("Invalid simulation options", 400, "INVALID_SIMULATION_OPTIONS")
    settings = current_settings()

    def worker():
        try:
            return simulate_mining(settings, series_id, payload)
        except (ValueError, RuntimeError, OSError) as error:
            return {"ok": False, "error": str(error)}

    return jsonify({"ok": True, "job": start_job("mining-simulation", worker)}), 202


@vocabulary_report_bp.post("/library/series/<int:series_id>/vocabulary-preparation/<operation>")
def start_vocabulary_preparation(series_id, operation):
    def refresh_report(settings, series_id, payload):
        started = monotonic()
        options = {"fullRebuild": True} if payload.get("fullRebuild") else {}
        refresh = refresh_vocabulary(settings, options)
        refresh_seconds = monotonic() - started
        logging.getLogger(__name__).info("Preparation Anki refresh: %.2fs", refresh_seconds)
        started = monotonic()
        options = {**payload, "force": bool(payload.get("fullRebuild"))}
        result = collect_preparation(settings, series_id, options)
        analysis_seconds = monotonic() - started
        logging.getLogger(__name__).info("Preparation analysis: %.2fs", analysis_seconds)
        performance = {
            "seriesId": series_id, "updatedAt": refresh.get("updatedAt"),
            "notesFound": refresh.get("notesFound"), "cardsChecked": refresh.get("cardsChecked"),
            "cardMode": refresh.get("cardMode"),
            "changes": refresh.get("changes"), "ankiTimings": refresh.get("timings"),
            "refreshSeconds": round(refresh_seconds, 3), "analysisSeconds": round(analysis_seconds, 3),
            "totalSeconds": round(refresh_seconds + analysis_seconds, 3),
            "cached": result.get("cached", False),
        }
        with contextlib.suppress(OSError):
            write_json_atomic(settings.data_dir / "preparation-performance.json", performance)
        return {**result, "performance": performance}

    operations = {"report": collect_preparation, "refresh": refresh_report,
                  "simulate": simulate_preparation, "preview": preview_reposition, "apply": apply_reposition}
    if operation not in operations:
        return error_response("Reposition is unavailable in this AnkiConnect integration",
                              409, "REPOSITION_UNAVAILABLE")
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict) or not isinstance(payload.get("selected", []), list) or not all(
        isinstance(item, str) for item in payload.get("selected", [])
    ):
        return error_response("Invalid preparation options", 400, "INVALID_PREPARATION_OPTIONS")
    settings = current_settings()
    if operation == "report":
        try:
            cached = cached_preparation_result(settings, series_id, payload)
            if cached is not None:
                return jsonify({"ok": True, "job": completed_job("vocabulary-preparation-report", cached)}), 202
        except (ValueError, RuntimeError, OSError):
            pass  # The worker preserves the existing source-error response.

    def worker():
        try:
            return operations[operation](settings, series_id, payload)
        except (ValueError, RuntimeError, OSError) as error:
            return {"ok": False, "error": str(error)}

    dedupe_key = None
    if operation == "report":
        dedupe_key = json.dumps(
            [str(settings.library_db_path), series_id, payload],
            sort_keys=True, ensure_ascii=False,
        )
    return jsonify({"ok": True, "job": start_job(f"vocabulary-preparation-{operation}", worker,
                                                dedupe_key=dedupe_key)}), 202
