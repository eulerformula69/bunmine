import base64
import io
import json
import math
import os
import subprocess
import threading
import wave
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


def load_engine():
    root = Path(__file__).resolve().parents[2] / "data" / "asr"
    kotoba = Path(os.getenv("BUNMINE_KOTOBA_MODEL", root / "kotoba"))
    if not os.getenv("BUNMINE_REAZON_MODEL") and (kotoba / "model.bin").is_file():
        from faster_whisper import WhisperModel

        model = WhisperModel(str(kotoba), device="cuda", compute_type="float16", local_files_only=True)

        def whisper(samples):
            segments, _ = model.transcribe(
                samples, language="ja", beam_size=1, temperature=0, condition_on_previous_text=False, vad_filter=True
            )
            return "".join(segment.text for segment in segments)

        return "Kotoba Whisper v2.0", whisper

    import sherpa_onnx

    folder = Path(os.getenv("BUNMINE_REAZON_MODEL", root / "model"))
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
        if _engine is None:
            _engine = load_engine()
        if _idle:
            _idle.cancel()
        _idle = threading.Timer(300, release)
        _idle.daemon = True
        _idle.start()
        name, decode = _engine
        return name, decode(samples).strip()
    finally:
        _lock.release()


def fragment(data, settings):
    if not isinstance(data, dict):
        raise ValueError("Invalid request")
    start, end = data.get("start"), data.get("end")
    if not all(type(v) in (float, int) and math.isfinite(v) for v in (start, end)):
        raise ValueError("Invalid time")
    if start < 0 or not 0.2 <= end - start <= 15.000001:
        raise ValueError("Выберите от 0,2 до 15 секунд")
    path, source, error = resolve_video_path_from_payload(data, settings)
    if error:
        raise ValueError(error[0]["error"])
    tracks, count = audio_tracks(path)
    selected = select_track(tracks, count, data)
    if selected is None:
        return {"requestId": data.get("requestId"), "tracks": tracks, "chooseTrack": True}
    index = selected["index"]
    pcm = extract(path, start, end, index)
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as wav:
        wav.setparams((1, 2, 16000, 0, "NONE", ""))
        wav.writeframes(pcm)
    model, text = recognize(pcm) if data.get("recognize") is True else ("", "")
    return {
        "requestId": data.get("requestId"),
        "start": start,
        "end": end,
        "source": source["source"],
        "trackIndex": index,
        "tracks": tracks,
        "multipleStreams": count > 1,
        "model": model,
        "text": text,
        "audio": base64.b64encode(buffer.getvalue()).decode("ascii"),
    }
