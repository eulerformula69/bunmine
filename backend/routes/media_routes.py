import os
import logging

from flask import Blueprint, current_app, jsonify, request, send_from_directory

from backend.ffmpeg_service import FFmpegError
from backend.api_response import exception_response, error_response, ok_response
from backend.services.dedupe_service import clean_srt_text_file
from backend.services.media_export_service import (
    MediaExportError,
    create_animated_webp,
    create_audio_clip,
    create_screenshot,
)
from backend.settings import Settings
from backend.services.word_audio_service import create_word_audio
from backend.utils_validation import is_within, safe_media_name, safe_uploaded_filename

logger = logging.getLogger(__name__)


media_bp = Blueprint("media", __name__)


def _settings() -> Settings:
    return current_app.config["SETTINGS"]


def _json_error(err: Exception, status: int = 500, code: str = "MEDIA_ERROR"):
    if isinstance(err, FFmpegError):
        return exception_response(err, status, code, public_message=str(err))
    return exception_response(err, status if status != 500 else None, code)


@media_bp.route("/upload-video", methods=["POST"])
def upload_video():
    settings = _settings()
    file = request.files.get("videoFile")
    if not file:
        return error_response("File was not received", 400, "MISSING_FILE")
    try:
        filename = safe_uploaded_filename(file.filename, settings.allowed_video_extensions)
    except ValueError as err:
        return _json_error(err, 400, "INVALID_FILENAME")

    save_path = settings.video_dir / filename
    file.save(save_path)
    return ok_response({"filename": filename, "baseName": os.path.splitext(filename)[0]})[0]


@media_bp.route("/upload-subtitle", methods=["POST"])
def upload_subtitle():
    settings = _settings()
    subtitle_file = request.files.get("subtitleFile")
    video_filename = request.form.get("videoFilename")

    if not subtitle_file:
        return error_response("Subtitle file is not received", 400, "MISSING_SUBTITLE")
    if not video_filename:
        return error_response("Video filename is required", 400, "MISSING_VIDEO_FILENAME")

    try:
        safe_video_filename = safe_uploaded_filename(video_filename, settings.allowed_video_extensions)
    except ValueError as err:
        return _json_error(err, 400, "INVALID_VIDEO_FILENAME")

    subtitle_ext = os.path.splitext(subtitle_file.filename or "")[1].lower()
    if subtitle_ext not in settings.allowed_subtitle_extensions:
        return error_response("Unsupported subtitle format", 400, "INVALID_SUBTITLE_EXTENSION")

    video_base_name = os.path.splitext(safe_video_filename)[0]
    subtitle_filename = f"{video_base_name}{subtitle_ext}"
    subtitle_path = settings.video_dir / subtitle_filename
    subtitle_file.save(subtitle_path)
    if subtitle_ext == ".srt":
        clean_srt_text_file(subtitle_path)
    for extension in settings.allowed_subtitle_extensions:
        stale_path = settings.video_dir / f"{video_base_name}{extension}"
        if stale_path != subtitle_path and stale_path.exists():
            stale_path.unlink()
    return ok_response({"filename": subtitle_filename})[0]


@media_bp.route("/current-video", methods=["GET"])
def current_video():
    settings = _settings()
    videos = [
        path
        for path in settings.video_dir.iterdir()
        if path.is_file() and path.suffix.lower() in settings.allowed_video_extensions
    ]
    if not videos:
        return jsonify({"ok": True, "filename": None, "subtitleFilename": None})

    latest_video = max(videos, key=lambda path: path.stat().st_mtime)
    subtitle_filename = None
    for extension in settings.allowed_subtitle_extensions:
        candidate = settings.video_dir / f"{latest_video.stem}{extension}"
        if candidate.exists():
            subtitle_filename = candidate.name
            break
    return jsonify({"ok": True, "filename": latest_video.name, "subtitleFilename": subtitle_filename})


@media_bp.route("/videos", methods=["GET"])
def list_videos():
    settings = _settings()
    videos = []
    for path in settings.video_dir.iterdir():
        if not path.is_file() or path.suffix.lower() not in settings.allowed_video_extensions:
            continue
        subtitle_candidate = next(
            (
                settings.video_dir / f"{path.stem}{extension}"
                for extension in settings.allowed_subtitle_extensions
                if (settings.video_dir / f"{path.stem}{extension}").exists()
            ),
            None,
        )
        videos.append(
            {
                "filename": path.name,
                "subtitleFilename": subtitle_candidate.name if subtitle_candidate else None,
                "modifiedTime": path.stat().st_mtime,
            }
        )
    videos.sort(key=lambda item: item["modifiedTime"], reverse=True)
    return jsonify({"ok": True, "videos": videos})


@media_bp.route("/video/<path:filename>")
def serve_video(filename):
    settings = _settings()
    try:
        safe_name = safe_media_name(filename)
    except ValueError as err:
        return _json_error(err, 400, "INVALID_FILENAME")
    video_path = settings.video_dir / safe_name
    if video_path.suffix.lower() not in settings.allowed_video_extensions:
        return error_response("Invalid video extension", 400, "INVALID_VIDEO_EXTENSION")
    if not is_within(settings.video_dir, video_path) or not video_path.is_file():
        return error_response("File not found", 404, "VIDEO_NOT_FOUND")
    return send_from_directory(str(settings.video_dir), safe_name)


@media_bp.route("/subtitle/<path:filename>")
def serve_subtitle(filename):
    settings = _settings()
    safe_name = os.path.basename(filename)
    subtitle_path = settings.video_dir / safe_name
    if not subtitle_path.exists():
        return error_response("Subtitle not found", 404, "SUBTITLE_NOT_FOUND")
    if os.path.splitext(safe_name)[1].lower() not in settings.allowed_subtitle_extensions:
        return error_response("Invalid subtitle extension", 400, "INVALID_SUBTITLE_EXTENSION")
    return send_from_directory(str(subtitle_path.parent), subtitle_path.name)


@media_bp.route("/screenshot", methods=["POST"])
def screenshot():
    try:
        return ok_response(create_screenshot(_settings(), request.get_json(silent=True) or {}))[0]
    except MediaExportError as err:
        return _json_error(err, err.status_code, "MEDIA_EXPORT_FAILED")
    except ValueError as err:
        return _json_error(err, 400, "INVALID_REQUEST")
    except RuntimeError as err:
        return _json_error(err, 500, "FFMPEG_SCREENSHOT_FAILED")


@media_bp.route("/animated-webp", methods=["POST"])
def animated_webp():
    try:
        return ok_response(create_animated_webp(_settings(), request.get_json(silent=True) or {}))[0]
    except MediaExportError as err:
        return _json_error(err, err.status_code, "MEDIA_EXPORT_FAILED")
    except ValueError as err:
        return _json_error(err, 400, "INVALID_REQUEST")
    except RuntimeError as err:
        return _json_error(err, 500, "FFMPEG_WEBP_FAILED")


@media_bp.route("/audio-to-anki", methods=["POST"])
def audio():
    try:
        return ok_response(create_audio_clip(_settings(), request.get_json(silent=True) or {}))[0]
    except MediaExportError as err:
        return _json_error(err, err.status_code, "MEDIA_EXPORT_FAILED")
    except ValueError as err:
        return _json_error(err, 400, "INVALID_REQUEST")
    except RuntimeError as err:
        return _json_error(err, 500, "FFMPEG_AUDIO_FAILED")


@media_bp.route("/word-audio", methods=["POST"])
def word_audio():
    try:
        return ok_response(create_word_audio(_settings(), request.get_json(silent=True) or {}))[0]
    except ValueError as err:
        return _json_error(err, 400, "INVALID_REQUEST")
    except RuntimeError as err:
        return _json_error(err, 500, "WORD_AUDIO_FAILED")


@media_bp.route("/get-temp-audio")
def get_temp_audio():
    settings = _settings()
    filename = request.args.get("filename")
    try:
        safe_name = safe_media_name(filename)
    except ValueError as err:
        return _json_error(err, 400, "INVALID_FILENAME")
    file_path = settings.audio_dir / safe_name
    if not file_path.exists() or not is_within(settings.audio_dir, file_path):
        return error_response("File not found", 404, "AUDIO_NOT_FOUND")
    return send_from_directory(str(settings.audio_dir), safe_name, mimetype="audio/mpeg")


@media_bp.route("/delete-video", methods=["DELETE"])
def delete_video():
    settings = _settings()
    filename = request.args.get("filename")
    if not filename:
        return error_response("filename is required", 400, "MISSING_FILENAME")
    try:
        safe_filename = safe_media_name(filename)
    except ValueError as err:
        return _json_error(err, 400, "INVALID_FILENAME")

    video_path = settings.video_dir / safe_filename
    if video_path.exists():
        video_path.unlink()
    video_base_name = os.path.splitext(safe_filename)[0]
    for extension in settings.allowed_subtitle_extensions:
        subtitle_path = settings.video_dir / f"{video_base_name}{extension}"
        if subtitle_path.exists():
            subtitle_path.unlink()

    for item in os.listdir(settings.video_dir):
        if item.startswith("temp_") and item.endswith(f"_{safe_filename}"):
            try:
                (settings.video_dir / item).unlink()
            except Exception:
                logger.exception("Could not remove temporary media file")
    return ok_response({"success": True})[0]


@media_bp.post("/asr-prewarm")
def asr_prewarm():
    from backend.services.fragment_prewarm import prewarm_for_source

    try:
        return ok_response(prewarm_for_source(request.get_json(silent=True), _settings()))
    except ValueError as err:
        return error_response(str(err), 400, "INVALID_PREWARM")
    except Exception as err:
        return exception_response(err, 503, "ASR_UNAVAILABLE")


@media_bp.post("/asr-fragment")
def asr_fragment():
    from backend.services.fragment_service import RecognitionBusy, fragment

    try:
        return ok_response(fragment(request.get_json(silent=True), _settings()))
    except RecognitionBusy:
        return error_response("Предыдущий фрагмент ещё обрабатывается", 409, "ASR_BUSY")
    except ValueError as err:
        return error_response(str(err), 400, "INVALID_FRAGMENT")
    except Exception as err:
        return exception_response(err, 503, "ASR_UNAVAILABLE",
                                  public_message="Проверьте FFmpeg, FFprobe и локальную модель ASR")


@media_bp.post("/fragment-audio")
def fragment_audio():
    from backend.services.fragment_audio import decode_window

    try:
        wav, _ = decode_window(request.get_json(silent=True), _settings())
        return current_app.response_class(bytes(wav), mimetype="audio/wav", headers={"Cache-Control": "no-store"})
    except ValueError as err:
        return error_response(str(err), 400, "INVALID_FRAGMENT")
    except Exception as err:
        return exception_response(err, 503, "AUDIO_UNAVAILABLE")


@media_bp.post("/fragment-waveform")
def fragment_waveform():
    from backend.services.fragment_audio import waveform

    from backend.services.fragment_speech import model_path, speech_activity

    try:
        data = request.get_json(silent=True)
        if isinstance(data, dict) and data.get("mode") == "speech":
            return ok_response({"speech": speech_activity(data, _settings()), "frameMs": 32})
        return ok_response({"peaks": waveform(data, _settings()), "speechAvailable": model_path() is not None})
    except ValueError as err:
        return error_response(str(err), 400, "INVALID_FRAGMENT")
    except Exception as err:
        return exception_response(err, 503, "WAVEFORM_UNAVAILABLE")
