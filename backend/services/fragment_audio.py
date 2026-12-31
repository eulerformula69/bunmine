"""Decode only a local window of the explicitly selected stream."""

import struct
import subprocess

from backend.services.fragment_service import resolve_fragment


def decode_window(data, settings, *, peaks=False):
    if not isinstance(data, dict) or not data.get("trackIndex") or not data.get("sourceVersion"):
        raise ValueError("Missing audio source")
    path, clip = resolve_fragment(data, settings, 30 if peaks else 15)
    start = clip["start"]
    args = [
        "ffmpeg",
        "-nostdin",
        "-v",
        "error",
        "-ss",
        str(start),
        "-i",
        str(path),
        "-map",
        f"0:{clip['trackIndex']}",
        "-t",
        str(clip["end"] - start),
    ]
    # Preserve the decoded channels, including phase differences. No gain or downmix.
    args += ["-c:a", "pcm_f32le", "-f", "wav", "-fs", "67108864", "pipe:1"]
    wav = bytearray(subprocess.run(args, check=True, capture_output=True, timeout=20).stdout)
    offset = 12
    while offset + 8 <= len(wav) and wav[offset : offset + 4] != b"data":
        size = struct.unpack_from("<I", wav, offset + 4)[0]
        offset += 8 + size + size % 2
    if offset + 8 >= len(wav) or len(wav) >= 67108864:
        raise ValueError("Audio window unavailable")
    # FFmpeg cannot seek back to finalize a piped RIFF header.
    struct.pack_into("<I", wav, 4, len(wav) - 8)
    struct.pack_into("<I", wav, offset + 4, len(wav) - offset - 8)
    return wav, offset + 8


def waveform(data, settings):
    import numpy as np

    wav, offset = decode_window(data, settings, peaks=True)
    channels = struct.unpack_from("<H", wav, 22)[0]
    samples = np.frombuffer(wav, dtype="<f4", offset=offset).reshape(-1, channels)
    # Group frames before combining channels so anti-phase material stays visible.
    bins = min(len(samples), 1200)
    indices = np.arange(bins) * len(samples) // bins
    peaks = np.maximum.reduceat(np.max(np.abs(samples), axis=1), indices)
    return np.rint(np.clip(np.nan_to_num(peaks), 0, 1) * 65535).astype(int).tolist()
