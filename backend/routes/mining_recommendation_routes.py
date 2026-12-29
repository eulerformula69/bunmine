import json
from subprocess import SubprocessError

from flask import Blueprint, jsonify, request

from backend.api_response import error_response
from backend.services.job_service import start_job, completed_job
from backend.services.mining_recommendations import (
    PLAYER_MIN_Q,
    PLAYER_MIN_SCORE,
    collect_episode_recommendations,
    collect_recommendations,
    cached_recommendations_result,
    recommendations_revision, tools_recommendation_filters,
)
from backend.services.recommendation_audio import check_recommendation_audio
from backend.services.recommendation_capture import capture_recommendation
from backend.services.subtitle_analysis import VocabularyReportError, validate_episode_ids
from backend.settings import current_settings

mining_recommendation_bp = Blueprint("mining-recommendations", __name__)


def _parse_float(value, default):
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError("Numeric filter expected")
    return float(value)


def _parse_int(value, default):
    if value is None:
        return default
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("Integer filter expected")
    return value


@mining_recommendation_bp.get("/library/series/<int:series_id>/mining-recommendations/revision")
def get_mining_recommendations_revision(series_id):
    try:
        ids = [int(value) for value in request.args.getlist("episodeIds")] if "episodeIds" in request.args else None
        return jsonify(recommendations_revision(current_settings(), series_id, ids))
    except (ValueError, OSError) as error:
        return error_response(str(error), 409, "RECOMMENDATIONS_SOURCE_UNAVAILABLE")


@mining_recommendation_bp.post("/library/series/<int:series_id>/mining-recommendations")
def start_mining_recommendations(series_id):
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict):
        return error_response("Invalid recommendations options", 400, "INVALID_RECOMMENDATIONS_OPTIONS")
    try:
        episode_ids = validate_episode_ids(payload["episodeIds"]) if "episodeIds" in payload else None
        mode = payload.get("mode", "tools")
        if mode not in {"tools", "player"}:
            raise ValueError("Invalid mode")
        max_examples = max(0, min(10, _parse_int(payload.get("maxExamples"), 3)))
        filters = tools_recommendation_filters(payload) if mode == "tools" else {
            "min_score": _parse_float(payload.get("minScore"), None),
            "min_q": _parse_float(payload.get("minQ"), None),
            "max_unknown": _parse_int(payload.get("maxUnknown"), None),
        }
        include_known = bool(payload.get("includeKnown"))
    except ValueError as error:
        return error_response(str(error), 400, "INVALID_RECOMMENDATIONS_OPTIONS")

    settings = current_settings()
    revision = None
    try:
        cached = cached_recommendations_result(
            settings, series_id, episode_ids=episode_ids, mode=mode,
            max_examples=max_examples, include_known=include_known, **filters,
        )
        if cached is not None:
            if mode == "tools":
                cached.pop("recommendations", None)
            return jsonify({"ok": True, "job": completed_job("mining-recommendations", cached)}), 202
        revision = recommendations_revision(settings, series_id, episode_ids)["revision"]
    except (VocabularyReportError, OSError):
        pass  # The worker preserves the existing source-error response.

    def worker():
        try:
            result = collect_recommendations(
                settings,
                series_id,
                episode_ids=episode_ids,
                mode=mode,
                max_examples=max_examples,
                include_known=include_known,
                **filters,
            )
            if mode == "tools":
                result.pop("recommendations", None)
            return result
        except (VocabularyReportError, OSError) as error:
            return {"ok": False, "error": str(error)}

    dedupe_key = json.dumps(
        [str(settings.library_db_path), series_id, revision, sorted(set(episode_ids)) if episode_ids else None,
         mode, max_examples, filters, include_known],
        separators=(",", ":"),
    )
    return jsonify({"ok": True, "job": start_job("mining-recommendations", worker,
                                                 dedupe_key=dedupe_key if revision else None)}), 202


@mining_recommendation_bp.get("/library/episodes/<int:episode_id>/mining-recommendations")
def get_episode_mining_recommendations(episode_id):
    try:
        min_score = float(request.args.get("minScore", PLAYER_MIN_SCORE))
        min_q = float(request.args.get("minQ", PLAYER_MIN_Q))
        max_unknown = int(request.args.get("maxUnknown", 2))
    except ValueError:
        return error_response("Invalid recommendations filter", 400, "INVALID_RECOMMENDATIONS_OPTIONS")
    try:
        return jsonify(
            collect_episode_recommendations(
                current_settings(),
                episode_id,
                min_score=min_score,
                min_q=min_q,
                max_unknown=max_unknown,
            )
        )
    except (VocabularyReportError, OSError) as error:
        return error_response(str(error), 409, "RECOMMENDATIONS_SOURCE_UNAVAILABLE")


@mining_recommendation_bp.post("/library/series/<int:series_id>/mining-recommendations/save")
def save_recommendation(series_id):
    rec = request.get_json(silent=True)
    if not isinstance(rec, dict):
        return error_response("Invalid recommendation", 400)
    try:
        candidate = capture_recommendation(current_settings(), series_id, rec)
        return jsonify(ok=True, candidateId=candidate["id"])
    except (ValueError, VocabularyReportError, OSError):
        return error_response("Check the video and refresh recommendations.", 409, "SCENE_UNAVAILABLE")


@mining_recommendation_bp.post("/library/series/<int:series_id>/mining-recommendations/audio")
def recommendation_audio(series_id):
    rec = request.get_json(silent=True)
    if not isinstance(rec, dict):
        return error_response("Invalid recommendation", 400)
    try:
        return jsonify(ok=True, **check_recommendation_audio(current_settings(), series_id, rec))
    except (ValueError, OSError, SubprocessError):
        return error_response("Could not check the audio. Check the video and subtitles.", 409, "AUDIO_UNAVAILABLE")
