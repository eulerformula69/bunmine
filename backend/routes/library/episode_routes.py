"""Library episode routes."""

from backend.api_response import exception_response

from flask import Blueprint, jsonify, request

from backend.repositories.playback_repository import (
    get_episode_playback,
    get_series_episode_playback,
    save_episode_progress,
    set_episode_completed,
)
from backend.library_deletion import delete_missing_library_episode
from backend.settings import current_settings
from backend.repositories.episode_repository import set_episode_ignored

library_episode_bp = Blueprint("library_episode", __name__)


@library_episode_bp.route("/library/episodes/<int:episode_id>/ignored", methods=["POST"])
def library_episode_ignored(episode_id):
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or type(data.get("ignored")) is not bool:
        return jsonify({"error": "ignored must be a boolean"}), 400
    try:
        found = set_episode_ignored(current_settings().library_db_path, episode_id, data["ignored"])
    except Exception as err:
        return exception_response(err)
    if not found:
        return jsonify({"error": "Episode not found"}), 404
    return jsonify({"ok": True, "episodeId": episode_id, "isIgnored": data["ignored"]})


@library_episode_bp.route("/library/episodes/<int:episode_id>/playback", methods=["GET"])
def library_episode_playback(episode_id):
    result = get_episode_playback(current_settings().library_db_path, episode_id)
    return _playback_response(result)


@library_episode_bp.route("/library/series/<int:series_id>/playback")
def library_series_episode_playback(series_id):
    episode = request.args.get("episodeId")
    season = request.args.get("season", "1")
    if not episode or not season.isascii() or not season.isdecimal() or len(season) > 18 or series_id >= 2**63:
        return jsonify({"error": "Episode not found"}), 404
    result = get_series_episode_playback(current_settings().library_db_path, series_id, episode, int(season))
    return _playback_response(result)


def _playback_response(result):
    if not result.get("found"):
        return jsonify({"error": "Episode not found"}), 404
    if result.get("error"):
        return jsonify({"error": result["error"]}), 404
    response = jsonify(result["playback"])
    response.cache_control.no_store = True
    return response


@library_episode_bp.route("/library/episodes/<int:episode_id>", methods=["DELETE"])
def library_episode_delete(episode_id):
    try:
        result = delete_missing_library_episode(current_settings().library_db_path, episode_id)
    except Exception as err:
        return exception_response(err)

    if not result.get("found"):
        return jsonify({"error": "Episode not found"}), 404
    if not result.get("deleted"):
        return jsonify({"error": "Episode still has existing media files"}), 409
    return jsonify({"ok": True, **result})


@library_episode_bp.route("/library/episodes/<int:episode_id>/progress", methods=["POST"])
def library_episode_progress(episode_id):
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or type(data.get("completed", False)) is not bool:
        return jsonify(error="Invalid progress"), 400
    if "progressEpoch" not in data:
        return jsonify(error="Reload the player to start a progress session"), 409
    if any(type(data.get(k)) is not int or not 0 < data[k] < 2**53 for k in ("progressEpoch", "sequence")):
        return jsonify(error="Invalid progress sequence"), 400
    times = (data.get("currentTimeSeconds"), data.get("sessionWatchedSeconds"))
    duration = data.get("durationSeconds")
    values = times if duration is None else (*times, duration)
    if any(type(v) not in (int, float) or not 0 <= v < 2**53 for v in values):
        return jsonify(error="Invalid progress time"), 400

    result = save_episode_progress(
        db_path=current_settings().library_db_path,
        episode_id=episode_id,
        current_time_seconds=times[0],
        duration_seconds=duration,
        watched_delta_seconds=0,
        completed=data.get("completed", False),
        progress_epoch=data["progressEpoch"],
        sequence=data["sequence"],
        session_watched=times[1],
    )
    if not result.get("found"):
        return jsonify({"error": "Episode not found"}), 404
    if result.get("stale"):
        return jsonify(error="Playback continued in another session. Reload the player to resume."), 409
    return jsonify({"ok": True, "progress": result["progress"]})


@library_episode_bp.route("/library/episodes/<int:episode_id>/completed", methods=["POST"])
def library_episode_completed(episode_id):
    data = request.get_json(silent=True) or {}
    completed = bool(data.get("completed", False))
    result = set_episode_completed(
        db_path=current_settings().library_db_path,
        episode_id=episode_id,
        completed=completed,
    )
    if not result.get("found"):
        return jsonify({"error": "Episode not found"}), 404
    return jsonify({"ok": True, "progress": result["progress"]})
