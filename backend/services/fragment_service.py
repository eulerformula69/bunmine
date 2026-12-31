import json
import math
import os
import subprocess
import threading
from pathlib import Path

from backend.services.video_service import resolve_video_path_from_payload

_lock = threading.Lock()
_engine = None
_idle = None


class RecognitionBusy(Exception):
    pass


def audio_tracks(path):
    probe = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "a",
            "-show_entries",
            "stream=index:stream_tags=language,title",
            "-of",
            "json",
            str(path),
        ],
        capture_output=True,
        check=True,
        timeout=10,
    )
    streams = json.loads(probe.stdout)["streams"]
    tracks = []
    for position, stream in enumerate(streams):
        tags = stream.get("tags", {})
        language = tags.get("language", "und").lower()
        if language in ("ja", "jpn", "und", ""):
            tracks.append(
                {
                    "index": str(stream["index"]),
                    "position": position,
                    "language": language or "und",
                    "title": tags.get("title", ""),
                }
            )
    if not tracks:
        raise ValueError("Не удалось определить японскую дорожку")
    return tracks, len(streams)


def select_track(tracks, count, data):
    if data.get("trackIndex") is not None:
        for track in tracks:
            if track["index"] == data["trackIndex"]:
                return track
        raise ValueError("Выбранная дорожка недоступна")
    if data.get("trackCount", count) != count:
        return None
    position = data.get("playingTrack")
    if type(position) is int:
        return next(
            (track for track in tracks if track["position"] == position and (count == 1 or track["language"] != "und")),
            None,
        )
    japanese = [track for track in tracks if track["language"] in ("ja", "jpn")]
    choices = japanese or tracks
    return choices[0] if len(choices) == 1 else None


def extract(path, start, end, index):
    return subprocess.run(
        [
            "ffmpeg",
            "-nostdin",
            "-v",
            "error",
            "-ss",
            str(start),
            "-i",
            str(path),
            "-map",
            f"0:{index}",
            "-t",
            str(end - start),
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "s16le",
            "pipe:1",
        ],
        check=True,
        capture_output=True,
        timeout=20,
    ).stdout


def model_config():
    root = Path(__file__).resolve().parents[2] / "data" / "asr"
    kotoba = Path(os.getenv("BUNMINE_KOTOBA_MODEL", root / "kotoba"))
    if not os.getenv("BUNMINE_REAZON_MODEL") and (kotoba / "model.bin").is_file():
        return "kotoba-v2-ja-fp16-beam1-vad", kotoba
    return "reazon-k2-v2-ja-int8-greedy", Path(os.getenv("BUNMINE_REAZON_MODEL", root / "model"))


def model_version():
    engine, folder = model_config()
    files = (
        ("model.bin", "config.json", "tokenizer.json")
        if engine.startswith("kotoba")
        else (
            "tokens.txt",
            "encoder-epoch-99-avg-1.int8.onnx",
            "decoder-epoch-99-avg-1.int8.onnx",
            "joiner-epoch-99-avg-1.int8.onnx",
        )
    )
    stamps = []
    for name in files:
        try:
            stat = (folder / name).stat()
            stamps.append(f"{stat.st_size}:{stat.st_mtime_ns}")
        except OSError:
            stamps.append("-")
    return engine + ":" + ":".join(stamps)


def load_engine():
    engine, folder = model_config()
    if engine.startswith("kotoba"):
        from faster_whisper import WhisperModel

        model = WhisperModel(str(folder), device="cuda", compute_type="float16", local_files_only=True)

        def whisper(samples):
            segments, _ = model.transcribe(
                samples, language="ja", beam_size=1, temperature=0, condition_on_previous_text=False, vad_filter=True
            )
            return "".join(segment.text for segment in segments)

        return "Kotoba Whisper v2.0", whisper

    import sherpa_onnx

    if not (folder / "tokens.txt").is_file():
        raise ValueError("Установите локальную модель ReazonSpeech или Kotoba")
    files = {part: str(folder / f"{part}-epoch-99-avg-1.int8.onnx") for part in ("encoder", "decoder", "joiner")}
    model = sherpa_onnx.OfflineRecognizer.from_transducer(
        **files, tokens=str(folder / "tokens.txt"), num_threads=4, provider="cpu", decoding_method="greedy_search"
    )

    def reazon(samples):
        stream = model.create_stream()
        stream.accept_waveform(16000, samples)
        model.decode_stream(stream)
        return stream.result.text

    return "ReazonSpeech k2 v2", reazon


def release():
    global _engine
    with _lock:
        if threading.current_thread() is _idle:
            _engine = None


def recognize(pcm):
    global _engine, _idle
    import numpy as np

    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    if not samples.size or np.max(np.abs(samples)) < 0.001:
        return "", ""
    if not _lock.acquire(timeout=0.1):
        raise RecognitionBusy
    try:
        version = model_version()
        if _engine is None or _engine[0] != version:
            _engine = None
            _engine = (version, *load_engine())
        if _idle:
            _idle.cancel()
        _idle = threading.Timer(300, release)
        _idle.daemon = True
        _idle.start()
        _, name, decode = _engine
        return name, decode(samples).strip()
    finally:
        _lock.release()


def resolve_fragment(data, settings, limit=15):
    if not isinstance(data, dict):
        raise ValueError("Invalid request")
    start, end = data.get("start"), data.get("end")
    if not all(type(v) in (float, int) and math.isfinite(v) for v in (start, end)):
        raise ValueError("Invalid time")
    if start < 0 or not 0.2 <= end - start <= limit + 0.000001:
        raise ValueError("Выберите от 0,2 до 15 секунд")
    path, source, error = resolve_video_path_from_payload(data, settings)
    if error:
        raise ValueError(error[0]["error"])
    tracks, count = audio_tracks(path)
    selected = select_track(tracks, count, data)
    stat = path.stat()
    version = f"{stat.st_size}:{stat.st_mtime_ns}"
    if data.get("sourceVersion", version) != version:
        raise ValueError("Видео изменилось. Откройте фрагмент заново")
    metadata = {
        "requestId": data.get("requestId"),
        "start": start,
        "end": end,
        "source": source["source"],
        "sourceVersion": version,
        "tracks": tracks,
        "multipleStreams": count > 1,
    }
    if selected is None:
        metadata["chooseTrack"] = True
    else:
        metadata["trackIndex"] = selected["index"]
    return path, metadata


def fragment(data, settings):
    path, result = resolve_fragment(data, settings)
    if result.get("chooseTrack"):
        return result
    model, text = "", ""
    if data.get("recognize") is True:
        pcm = extract(path, result["start"], result["end"], result["trackIndex"])
        model, text = recognize(pcm)
    return {**result, "model": model, "text": text, "modelVersion": model_version(), "language": "ja"}
