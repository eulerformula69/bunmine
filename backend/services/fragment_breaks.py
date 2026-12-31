"""Optional transcript layout hints; never edit or re-decode recognized text."""
import logging
import math
import unicodedata
from itertools import groupby, pairwise

_FRAME_MS = 32
_MIN_SPEECH_FRAMES = 3
_MIN_PAUSE_MS = 500
_TIME_MARGIN_MS = 200
_AMBIGUITY_MS = 80
_logger = logging.getLogger(__name__)


def _runs(frames):
    start = 0
    for value, group in groupby(frames):
        end = start + sum(1 for _ in group)
        yield bool(value), start, end
        start = end


def pause_intervals(frames):
    """Internal gaps only, in milliseconds on the original (untrimmed) PCM."""
    merged = list(frames)
    for speech, start, end in _runs(frames):
        if not speech and start and end < len(merged) and end - start < _MIN_SPEECH_FRAMES:
            merged[start:end] = [1] * (end - start)
    speech_runs = [
        (start, end) for speech, start, end in _runs(merged)
        if speech and end - start >= _MIN_SPEECH_FRAMES
    ]
    return [
        (a[1] * _FRAME_MS, b[0] * _FRAME_MS)
        for a, b in pairwise(speech_runs)
        if (b[0] - a[1]) * _FRAME_MS >= _MIN_PAUSE_MS
    ]


def _lexical_ends(text):
    # Reuse the project's dictionary, but a per-call tokenizer (not shared mutable state).
    from sudachipy import SplitMode

    from backend.services.sudachi_variants import get_dictionary

    return {m.end() for m in get_dictionary().tokenizer().tokenize(text, SplitMode.C)}


def _safe_boundary(text, offset):
    if not 0 < offset < len(text):
        return False
    before, after = text[offset - 1], text[offset]
    # Conservative Japanese layout guard: only before letters/numbers; allow ordinary
    # closing punctuation on the left. No extra space around existing whitespace,
    # combining marks, emoji, joiners, or an opening quote / bracket.
    left, right = unicodedata.category(before), unicodedata.category(after)
    if left[0] not in "LN" and left not in {"Pe", "Pf", "Po"}:
        return False
    if right[0] not in "LN":
        return False
    # Jamo may form a grapheme across two letters.
    for char in (before, after):
        code = ord(char)
        if 0x1100 <= code <= 0x11FF or 0xA960 <= code <= 0xA97F or 0xD7B0 <= code <= 0xD7FF:
            return False
    return True


def phrase_offsets(segments, text, frames):
    """Return sorted unique Python Unicode codepoint indices into the final text."""
    if len(segments) < 2 or not text:
        return []
    raw = "".join(s.text for s in segments)
    # A timestamp from faster-whisper.transcribe is already restored to the input
    # timeline by faster-whisper, including its internal VAD time mapping.
    if text != raw.strip():
        return []
    leading = len(raw) - len(raw.lstrip())
    candidates = []
    position = -leading
    for a, b in pairwise(segments):
        position += len(a.text)
        if not 0 < position < len(text) or not a.text.strip() or not b.text.strip():
            continue
        end, start = a.end * 1000, b.start * 1000
        if not all(math.isfinite(v) and v >= 0 for v in (end, start)):
            continue
        candidates.append((position, end, start))
    chosen = set()
    for left, right in pause_intervals(frames):
        middle = (left + right) / 2
        rivals = sorted(
            (abs((end + start) / 2 - middle), offset)
            for offset, end, start in candidates
            if end <= right + _TIME_MARGIN_MS and start >= left - _TIME_MARGIN_MS
            and left - _TIME_MARGIN_MS <= (end + start) / 2 <= right + _TIME_MARGIN_MS
        )
        if not rivals or (len(rivals) > 1 and rivals[1][0] - rivals[0][0] < _AMBIGUITY_MS):
            continue
        chosen.add(rivals[0][1])
    safe = {offset for offset in chosen if _safe_boundary(text, offset)}
    return sorted(safe & _lexical_ends(text)) if safe else []


def optional_phrase_offsets(segments, text, pcm):
    # Silence, malformed metadata, unavailable optional VAD or Sudachi must never
    # prevent the original transcript reaching the editor. No network/model setup.
    if len(segments) < 2 or not text:
        return []
    try:
        from backend.services.fragment_speech import _session, activity_frames, model_path

        path = model_path()
        if path is None:
            return []
        return phrase_offsets(segments, text, activity_frames(pcm, _session(path)))
    except Exception:
        _logger.debug("Skipping optional transcript phrase layout", exc_info=True)
        return []
