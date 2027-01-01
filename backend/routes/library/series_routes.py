"""Library series routes."""
from pathlib import Path

from backend.api_response import error_response, exception_response

from flask import Blueprint, jsonify, request

from backend.repositories.library_repository import (
    get_library_series_debug,
    get_library_series_detail,
    get_library_series_files_debug,
    library_series_exists,
    rename_series,
)
from backend.library_scanner import normalize_title
from backend.library_deletion import delete_library_series
from backend.services.library_service import list_visible_library_series, relink_library_series_files
from backend.services.series_names import add_series_name, read_series_names, save_series_names
from backend.settings import current_settings
from backend.utils_validation import is_within

library_series_bp = Blueprint("library_series", __name__)


@library_series_bp.route("/library/debug/series", methods=["GET"])
def library_debug_series():
    return jsonify({"series": get_library_series_debug(current_settings().library_db_path)})


@library_series_bp.route("/library/debug/series/<int:series_id>/files", methods=["GET"])
def library_debug_series_files(series_id):
    result = get_library_series_files_debug(current_settings().library_db_path, series_id)
    status_code = 200 if result.get("found") else 404
    return jsonify(result), status_code


@library_series_bp.route("/library/series", methods=["GET"])
def library_series_list():
    settings = current_settings()
    return jsonify({"series": list_visible_library_series(settings.library_db_path, settings.media_library_dir)})


@library_series_bp.route("/library/series/<int:series_id>", methods=["GET"])
def library_series_detail(series_id):
    result = get_library_series_detail(current_settings().library_db_path, series_id)
    status_code = 200 if result.get("found") else 404
    return jsonify(result), status_code


@library_series_bp.post("/library/series/<int:series_id>/title")
def library_series_rename(series_id):
    data = request.get_json(silent=True)
    title = data.get("title") if isinstance(data, dict) else None
    if not isinstance(title, str) or not 1 <= len(title.strip()) <= 512 or "\x00" in title:
        return error_response("Enter a title with 1 to 512 characters", 400, "INVALID_TITLE")
    title = title.strip()
    if not rename_series(current_settings().library_db_path, series_id, title, normalize_title(title)):
        return error_response("Series not found", 404, "SERIES_NOT_FOUND")
    return jsonify(ok=True)


@library_series_bp.route("/library/series/<int:series_id>", methods=["DELETE"])
def library_series_delete(series_id):
    try:
        result = delete_library_series(current_settings().library_db_path, series_id)
    except Exception as err:
        return exception_response(err)

    if not result.get("found"):
        return jsonify({"error": "Series not found"}), 404
    return jsonify({"ok": True, **result})


@library_series_bp.route("/library/series/<int:series_id>/relink", methods=["POST"])
def library_series_relink(series_id):
    data = request.get_json(silent=True) or {}
    raw_path = str(data.get("path") or "").strip()
    if not raw_path:
        return jsonify({"error": "path is required"}), 400

    target_path = Path(raw_path).expanduser().resolve()
    if not is_within(current_settings().media_library_dir, target_path):
        return jsonify({"error": "Path is outside MEDIA_LIBRARY_DIR"}), 400
    if not target_path.exists():
        return jsonify({"error": "Path does not exist"}), 400

    try:
        result = relink_library_series_files(
            db_path=current_settings().library_db_path,
            series_id=series_id,
            new_base=target_path,
            media_root=current_settings().media_library_dir,
        )
    except Exception as err:
        return exception_response(err)

    if not result.get("found"):
        return jsonify({"error": "Series not found"}), 404
    return jsonify({"ok": True, **result})


@library_series_bp.route("/library/series/<int:series_id>/names", methods=["GET", "PUT", "POST"])
def library_series_names(series_id):
    settings = current_settings()
    if not library_series_exists(settings.library_db_path, series_id):
        return error_response("Series not found", 404, "SERIES_NOT_FOUND")
    try:
        if request.method == "GET":
            names = read_series_names(settings, series_id)
        else:
            payload = request.get_json(silent=True)
            data = payload if isinstance(payload, dict) else {}
            if request.method == "PUT":
                names = save_series_names(settings, series_id, data.get("names"))
            else:
                names = add_series_name(settings, series_id, data.get("name"))
        return jsonify({"ok": True, "names": names})
    except (ValueError, OSError) as error:
        return error_response(str(error), 400, "INVALID_SERIES_NAMES")
