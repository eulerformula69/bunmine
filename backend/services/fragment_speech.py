"""Optional, local speech activity for visualization. Never changes the selected audio."""
import os
from functools import lru_cache
from importlib.util import find_spec
from pathlib import Path

from backend.services.fragment_service import extract, resolve_fragment


def model_path():
    if find_spec("onnxruntime") is None:
        return None
    explicit = os.getenv("BUNMINE_VAD_MODEL")
    if explicit:
        path = Path(explicit).expanduser()
    else:
        # Locate the bundled asset without importing the ASR engine or downloading weights.
        pkg = find_spec("faster_whisper")
        if pkg is None or not pkg.origin:
            return None
        path = Path(pkg.origin).parent / "assets" / "silero_vad_v6.onnx"
    return path if path.is_file() else None


@lru_cache(maxsize=1)
def _session(path):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = options.inter_op_num_threads = 1
    options.enable_cpu_mem_arena = False
    return ort.InferenceSession(str(path), sess_options=options, providers=["CPUExecutionProvider"])


def activity_frames(pcm, session):
    import numpy as np

    # Batched Silero v6 from faster-whisper: 512 samples at 16 kHz plus 64 preceding samples.
    samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
    if not samples.size:
        return []
    frames = np.pad(samples, (0, -len(samples) % 512)).reshape(-1, 512)
    context = np.zeros((len(frames), 64), np.float32)
    context[1:] = frames[:-1, -64:]
    state = np.zeros((1, 1, 128), np.float32)
    result = session.run(None, {"input": np.concatenate((context, frames), axis=1), "h": state, "c": state})[0]
    return (result.reshape(-1) >= 0.5).astype(int).tolist()


def speech_activity(data, settings):
    if not isinstance(data, dict) or not data.get("trackIndex") or not data.get("sourceVersion"):
        raise ValueError("Missing audio source")
    path, clip = resolve_fragment(data, settings, 30)
    model = model_path()
    if model is None:
        raise RuntimeError("Local speech detector not installed")
    return activity_frames(extract(path, clip["start"], clip["end"], clip["trackIndex"]), _session(model))
