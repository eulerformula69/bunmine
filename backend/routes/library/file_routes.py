"""Library file routes."""

import subprocess
from pathlib import Path
from backend.services import playback_copy
from backend.services.video_service import resolve_media_file

from backend.api_response import exception_response

from flask import Blueprint, jsonify, request, send_file, send_from_directory

from backend.library_scanner import scan_library
from backend.repositories.library_repository import (
    get_library_db_status,
    refresh_library_file_existence,
)
from backend.services.job_service import get_job, release_analysis, report_job_progress, start_job
from backend.settings import current_settings
from backend.utils_validation import is_within

library_file_bp = Blueprint("library_file", __name__)


@library_file_bp.post("/library/refresh-files")
def library_refresh_files():
    return jsonify({"ok": True, **refresh_library_file_existence(current_settings().library_db_path)})


def _choose_folder_dialog(initial_dir: Path) -> str | None:
    try:
        import tkinter as tk
        from tkinter import filedialog
    except Exception as err:
        raise RuntimeError(f"Folder dialog is not available: {err}") from err

    root = tk.Tk()
    root.withdraw()
    root.attributes("-topmost", True)
    try:
        selected = filedialog.askdirectory(initialdir=str(initial_dir), mustexist=True)
    finally:
        root.destroy()
    return selected or None


@library_file_bp.route("/library/config", methods=["GET"])
def library_config():
    settings = current_settings()
    return jsonify(
        {
            "mediaLibraryDir": str(settings.media_library_dir),
            "exists": settings.media_library_dir.exists(),
            "isDirectory": settings.media_library_dir.is_dir(),
            "videoExtensions": sorted(settings.allowed_video_extensions),
            "subtitleExtensions": sorted(settings.allowed_subtitle_extensions),
        }
    )


@library_file_bp.route("/library/db/status", methods=["GET"])
def library_db_status():
    return jsonify(get_library_db_status(current_settings().library_db_path))


@library_file_bp.route("/library/scan", methods=["POST"])
def library_scan():
    settings = current_settings()
    job = start_job(
        "library-scan",
        lambda: scan_library(
            db_path=settings.library_db_path,
            media_root=settings.media_library_dir,
            video_extensions=settings.allowed_video_extensions,
            subtitle_extensions=settings.allowed_subtitle_extensions,
            progress_callback=report_job_progress,
        ),
    )
    return jsonify({"ok": True, "job": job}), 202


@library_file_bp.delete("/library/jobs/<job_id>/subscriptions/<token>")
def release_job(job_id, token):
    release_analysis(job_id, token)
    return "", 204


@library_file_bp.route("/library/jobs/<job_id>", methods=["GET"])
def library_job_status(job_id):
    job = get_job(job_id)
    if not job:
        return jsonify({"error": "Job not found"}), 404
    return jsonify({"ok": True, "job": job})


@library_file_bp.route("/library/dialog/folder", methods=["POST"])
def library_choose_folder_dialog():
    data = request.get_json(silent=True) or {}
    raw_initial = str(data.get("initialPath") or "").strip()

    initial_path = current_settings().media_library_dir
    if raw_initial:
        candidate = Path(raw_initial).expanduser().resolve()
        if candidate.exists():
            initial_path = candidate if candidate.is_dir() else candidate.parent

    try:
        selected = _choose_folder_dialog(initial_path)
    except Exception as err:
        return exception_response(err)

    if not selected:
        return jsonify({"cancelled": True, "path": None})

    return jsonify({"cancelled": False, "path": selected})


@library_file_bp.route("/library/scan-path", methods=["POST"])
def library_scan_path():
    settings = current_settings()
    data = request.get_json(silent=True) or {}
    raw_path = str(data.get("path") or "").strip()
    if not raw_path:
        return jsonify({"error": "path is required"}), 400

    target_path = Path(raw_path).expanduser().resolve()
    if not target_path.exists() or not target_path.is_dir():
        return jsonify({"error": "Path must be an existing directory"}), 400
    if not is_within(settings.media_library_dir, target_path):
        return jsonify({"error": "Path must be inside MEDIA_LIBRARY_DIR"}), 403

    job = start_job(
        "library-scan-path",
        lambda: scan_library(
            db_path=settings.library_db_path,
            media_root=target_path,
            library_root=settings.media_library_dir,
            video_extensions=settings.allowed_video_extensions,
            subtitle_extensions=settings.allowed_subtitle_extensions,
            progress_callback=report_job_progress,
        ),
    )
    return jsonify({"ok": True, "job": job}), 202


@library_file_bp.route("/library/file/<int:file_id>", methods=["GET"])
def serve_library_file(file_id):
    settings = current_settings()
    file_path, _, error = resolve_media_file(file_id, settings)
    if error:
        return jsonify(error[0]), error[1]
    if request.args.get("part") == "sub":
        data = file_path.with_suffix(".sub")
        if file_path.suffix.lower() != ".idx" or not is_within(settings.media_library_dir, data):
            return jsonify({"error": "Invalid subtitle pair"}), 404
        file_path = data
    return send_from_directory(str(file_path.parent), file_path.name, as_attachment=False)


def _media_action(file_id, action):
    settings = current_settings()
    path, info, error = resolve_media_file(file_id, settings)
    if error:
        return jsonify(error[0]), error[1]
    if info["file_type"] != "video":
        return jsonify(error="Not a video"), 400
    root = settings.data_dir / "playback-cache"
    if root.resolve() != settings.data_dir.resolve() / root.name:
        return jsonify(error="Invalid cache directory"), 403
    try:
        return action(path, root, request.remote_addr)
    except (OSError, KeyError, subprocess.SubprocessError, ValueError):
        return jsonify(error="Не удалось прочитать или перепаковать потоки без перекодирования. Откройте на ПК"), 422


@library_file_bp.get("/library/file/<int:file_id>/streams")
def playback_streams(file_id):
    def describe(path, root, _client):
        playback_copy.cleanup(root)
        return jsonify(playback_copy.describe(path))

    return _media_action(file_id, describe)


@library_file_bp.post("/library/file/<int:file_id>/remux")
def prepare_remux(file_id):
    def prepare(path, root, client):
        data = request.get_json(silent=True)
        if not isinstance(data, dict):
            return jsonify(error="Invalid JSON"), 400
        key = playback_copy.prepare(root, path, data, client, current_settings().subprocess_timeout_seconds)
        return jsonify(url=f"/library/file/{file_id}/remux/{key}")

    return _media_action(file_id, prepare)


@library_file_bp.get("/library/file/<int:file_id>/remux/<key>")
def serve_remux(file_id, key):
    def serve(path, root, client):
        target = playback_copy.cached(root, path, key, client)
        if not target:
            return jsonify(error="Временный файл недоступен"), 404
        response = send_file(target, conditional=True, mimetype="video/mp4", etag=key)
        response.cache_control.no_store = True
        return response

    return _media_action(file_id, serve)
