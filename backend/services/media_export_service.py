from functools import wraps
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

from PIL import Image

from backend.services.card_subtitles import CardCaptions, LAYOUT_VERSION
from backend.ffmpeg_service import run_subprocess
from backend.services.dedupe_service import get_cached_media, make_dedupe_key, save_cached_media
from backend.services.image_subtitle_service import clip_subtitle_cues, screenshot_subtitle_text
from backend.services.video_service import resolve_video_path_from_payload
from backend.settings import Settings
from backend.utils_validation import to_float


def _export_identity(path, identity, data):
    if identity["source"] != "library":
        return identity
    stat = path.stat()
    version = f"{stat.st_size}:{stat.st_mtime_ns}"
    if data.get("sourceVersion", version) != version:
        raise ValueError("Видео изменилось. Откройте серию заново")
    return {**identity, "version": version}


def _serialize_output(function):
    # Separate locks allow the audio and image of one scene to run concurrently.
    lock = Lock()

    @wraps(function)
    def run(*args, **kwargs):
        with lock:
            return function(*args, **kwargs)

    return run


@_serialize_output
def create_screenshot(settings: Settings, data: dict) -> dict:
    t_val = data.get("time")
    if t_val is None:
        raise ValueError("time is required")
    text = screenshot_subtitle_text(data, to_float(t_val))

    video_path_obj, video_identity, error_response = resolve_video_path_from_payload(data, settings)
    if error_response:
        payload, status_code = error_response
        raise MediaExportError(payload.get("error", "Invalid video payload"), status_code)

    screenshot_payload = {
        "video": _export_identity(video_path_obj, video_identity, data),
        "time": round(to_float(t_val), 3),
        "text": text,
        "layout": LAYOUT_VERSION,
    }
    screenshot_key = make_dedupe_key("screenshot", screenshot_payload)
    cached_filename = get_cached_media(settings, "screenshot", screenshot_key)
    if cached_filename:
        return {"filename": cached_filename, "reused": True}

    screenshot_filename = f"screenshot_{screenshot_key[:24]}.jpg"
    final_path = settings.screenshot_dir / screenshot_filename
    with TemporaryDirectory(dir=settings.video_dir) as directory:
        raw = Path(directory) / "frame.png"
        cmd = [
            "ffmpeg", "-y", "-ss", str(t_val), "-i", str(video_path_obj),
            "-vframes", "1", str(raw),
        ]
        run_subprocess(cmd, settings.subprocess_timeout_seconds)
        with Image.open(raw) as frame:
            captions = CardCaptions(frame.size, [text], settings.fonts_dir)
            captions.render(frame).save(final_path, quality=92)
    save_cached_media(settings, "screenshot", screenshot_key, screenshot_filename)
    return {"filename": screenshot_filename, "reused": False}


@_serialize_output
def create_animated_webp(settings: Settings, data: dict) -> dict:
    start = data.get("start")
    end = data.get("end")
    if start is None or end is None:
        raise ValueError("start and end are required")

    video_path_obj, video_identity, error_response = resolve_video_path_from_payload(data, settings)
    if error_response:
        payload, status_code = error_response
        raise MediaExportError(payload.get("error", "Invalid video payload"), status_code)

    start_f = round(to_float(start), 3)
    end_f = round(to_float(end), 3)
    if end_f <= start_f:
        end_f = start_f + 0.5
    duration = min(end_f - start_f, 8.0)
    cues = clip_subtitle_cues(data, start_f, duration)

    webp_payload = {
        "video": _export_identity(video_path_obj, video_identity, data),
        "start": start_f,
        "duration": round(duration, 3),
        "imageSubtitleMode": data.get("imageSubtitleMode", "all"),
        "cues": cues,
        "layout": LAYOUT_VERSION,
    }
    webp_key = make_dedupe_key("screenshot", webp_payload)
    cached_filename = get_cached_media(settings, "screenshot", webp_key)
    if cached_filename:
        return {"filename": cached_filename, "reused": True}

    webp_filename = f"webp_{webp_key[:24]}.webp"
    final_path = settings.screenshot_dir / webp_filename
    with TemporaryDirectory(dir=settings.video_dir) as directory:
        cmd = [
            "ffmpeg", "-y", "-ss", str(start_f), "-t", str(duration), "-i", str(video_path_obj),
            "-vf", "setpts=PTS-STARTPTS,fps=10,scale=480:-2:flags=lanczos",
            "-an", str(Path(directory) / "%03d.png"),
        ]
        run_subprocess(cmd, settings.subprocess_timeout_seconds)
        paths = sorted(Path(directory).glob("*.png"))
        if not paths:
            raise ValueError("No video frames for animated WebP")
        texts = [
            " ".join(cue["text"] for cue in cues if cue["start"] <= index / 10 < cue["end"])
            for index in range(len(paths))
        ]
        with Image.open(paths[0]) as first:
            captions = CardCaptions(first.size, texts, settings.fonts_dir)
        frames = []
        for index, path in enumerate(paths):
            with Image.open(path) as frame:
                frames.append(captions.render(frame, index))
        frames[0].save(
            final_path, save_all=True, append_images=frames[1:], duration=100, loop=0, quality=80,
        )
    save_cached_media(settings, "screenshot", webp_key, webp_filename)
    return {"filename": webp_filename, "reused": False}


@_serialize_output
def create_audio_clip(settings: Settings, data: dict) -> dict:
    start = data.get("start")
    end = data.get("end")
    track_index = data.get("trackIndex", "default")
    volume_level = data.get("volume", "1")

    if start is None or end is None:
        raise ValueError("start and end are required")

    video_path_obj, video_identity, error_response = resolve_video_path_from_payload(
        data,
        settings,
    )
    if error_response:
        payload, status_code = error_response
        raise MediaExportError(
            payload.get("error", "Invalid video payload"),
            status_code,
        )

    start_f = round(to_float(start), 3)
    end_f = round(to_float(end), 3)
    duration_f = round(end_f - start_f, 3)

    volume_f = round(to_float(volume_level, 1.0), 3)
    track_str = str(track_index or "default")

    if start_f < 0:
        raise ValueError(f"Invalid audio start time: {start_f}")

    if duration_f <= 0:
        raise ValueError(f"Invalid audio interval: start={start_f}, end={end_f}")

    audio_payload = {
        "exportVersion": 2,
        "video": _export_identity(video_path_obj, video_identity, data),
        "start": start_f,
        "end": end_f,
        "trackIndex": track_str,
        "volume": volume_f,
    }

    audio_key = make_dedupe_key("audio", audio_payload)

    cached_filename = get_cached_media(settings, "audio", audio_key)
    if cached_filename:
        return {
            "filename": cached_filename,
            "url": f"/get-temp-audio?filename={cached_filename}",
            "reused": True,
        }

    audio_filename = f"audio_{audio_key[:24]}.mp3"
    audio_path = settings.audio_dir / audio_filename

    cmd = [
        "ffmpeg",
        "-y",
        # Переходим к началу предложения до декодирования файла.
        "-ss",
        str(start_f),
        "-i",
        str(video_path_obj),
        # Вырезаем длительность предложения.
        "-t",
        str(duration_f),
    ]

    if track_str != "default":
        cmd.extend(
            [
                "-map",
                f"0:{track_str}",
            ]
        )

    cmd.extend(
        [
            "-vn",
            "-af",
            f"volume={volume_f}",
            "-c:a",
            "libmp3lame",
            "-q:a",
            "2",
            str(audio_path),
        ]
    )

    run_subprocess(cmd, settings.subprocess_timeout_seconds)

    save_cached_media(settings, "audio", audio_key, audio_filename)

    return {
        "filename": audio_filename,
        "url": f"/get-temp-audio?filename={audio_filename}",
        "reused": False,
    }


class MediaExportError(RuntimeError):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.status_code = status_code
