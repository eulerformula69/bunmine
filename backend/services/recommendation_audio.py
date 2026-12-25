"""Measure the selected recommendation without creating Anki media."""
import math
import subprocess
import sys
from array import array
from threading import BoundedSemaphore

from backend.services.recommendation_capture import recommendation_snapshot
from backend.services.video_service import resolve_video_path_from_payload

_SLOTS = BoundedSemaphore(2)
_SAMPLE_RATE = 16000
_WINDOW = _SAMPLE_RATE // 50


def _dbfs(amplitude):
    return round(20 * math.log10(max(amplitude, 0.000001)), 1)


def measure_levels(pcm):
    samples = array("f")
    samples.frombytes(pcm)
    if sys.byteorder != "little":
        samples.byteswap()
    if not samples or not all(map(math.isfinite, samples)):
        raise ValueError("No audio samples")
    quiet = clipped = 0
    energy = peak = 0.0
    for start in range(0, len(samples), _WINDOW):
        frame = samples[start:start + _WINDOW]
        power = sum(value * value for value in frame)
        if power < len(frame) * 10 ** (-45 / 10):
            quiet += len(frame)
        energy += power
        peak = max(peak, max(map(abs, frame)))
        clipped += sum(abs(value) >= 1 for value in frame)
    rms = _dbfs(math.sqrt(energy / len(samples)))
    if clipped * 1000 >= len(samples):
        status = "clipping"
    elif quiet == len(samples):
        status = "silent"
    elif rms < -32:
        status = "quiet"
    elif quiet * 2 >= len(samples):
        status = "pauses"
    else:
        status = "normal"
    return {"level": status, "rms": rms, "peak": _dbfs(peak), "quietPercent": round(100 * quiet / len(samples))}


def check_recommendation_audio(settings, series_id, rec):
    scene = recommendation_snapshot(settings, series_id, rec)
    path, _, error = resolve_video_path_from_payload(scene["videoPayload"], settings)
    start = scene["audioStart"]
    duration = scene["audioEnd"] - start
    if error or not math.isfinite(start) or not 0 < duration <= 30:
        raise ValueError("Invalid media interval")
    with _SLOTS:
        result = subprocess.run([
            "ffmpeg", "-nostdin", "-v", "error", "-ss", str(start), "-i", str(path),
            "-t", str(duration), "-vn", "-af", f"volume={scene['volumeLevel']}",
            "-ac", "1", "-ar", str(_SAMPLE_RATE), "-f", "f32le", "pipe:1",
        ], capture_output=True, check=True, timeout=min(20, settings.subprocess_timeout_seconds))
    return measure_levels(result.stdout)
