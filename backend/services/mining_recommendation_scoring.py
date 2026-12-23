"""Difficulty and frequency scores for mining recommendations."""
from __future__ import annotations

from functools import lru_cache
import hashlib
import json
import math

from backend.settings import Settings
from backend.text_processing import normalize_key


WEIGHT_D = 0.30
WEIGHT_Q = 0.45
WEIGHT_F_SERIES = 0.10
WEIGHT_F_GENERAL = 0.15

def target_identity(lemma: str, reading: str = "") -> str:
    norm_lemma = normalize_key(lemma)
    norm_reading = normalize_key(reading)
    return f"{norm_lemma}[{norm_reading}]" if norm_reading else norm_lemma


def difficulty_score(unknown_count: int, unique_unknown_count: int) -> float:
    if unknown_count <= 0:
        return 0.0
    if unknown_count == 1:
        return 100.0
    base_map = {2: 65.0, 3: 30.0, 4: 15.0}
    base = base_map.get(unknown_count, 0.0)
    if unknown_count >= 2 and unique_unknown_count == 1:
        return min(100.0, base + 15.0)
    return base


def series_frequency_score(count: int) -> float:
    if count <= 0:
        return 0.0
    return 100.0 * min(1.0, math.log1p(count) / math.log(21.0))


def general_frequency_score(rank: int | None) -> float | None:
    if rank is None or rank <= 0:
        return None
    raw = math.log(50000.0 / float(rank)) / math.log(100.0)
    return 100.0 * max(0.0, min(1.0, raw))


def combined_score(
    d_score: float,
    q_score: float,
    f_series: float,
    f_general: float | None,
) -> float:
    if f_general is None:
        return (WEIGHT_D * d_score + WEIGHT_Q * q_score + WEIGHT_F_SERIES * f_series) / 0.85
    return (
        WEIGHT_D * d_score
        + WEIGHT_Q * q_score
        + WEIGHT_F_SERIES * f_series
        + WEIGHT_F_GENERAL * f_general
    )


def _load_general_frequency(settings: Settings) -> tuple[dict[str, int], dict[str, str] | None]:
    """Load optional local frequency dictionary from data/frequency/*.json."""
    freq_dir = settings.data_dir / "frequency"
    if not freq_dir.is_dir():
        return {}, None
    candidates = sorted(freq_dir.glob("*.json"))
    if not candidates:
        return {}, None
    try:
        raw = candidates[0].read_bytes()
    except OSError:
        return {}, None
    return _frequency_snapshot(candidates[0].stem, raw)


@lru_cache(maxsize=1)
def _frequency_snapshot(stem, raw):
    try:
        payload = json.loads(raw)
    except ValueError:
        return {}, None
    if not isinstance(payload, dict):
        return {}, None
    entries = payload.get("ranks") if isinstance(payload.get("ranks"), dict) else payload
    index: dict[str, int] = {}
    for key, value in entries.items():
        if isinstance(value, int) and not isinstance(value, bool) and value > 0:
            index[normalize_key(str(key))] = value
    if not index:
        return {}, None
    meta = {
        "name": str(payload.get("name") or stem),
        "version": str(payload.get("version") or "1"),
        "digest": hashlib.sha256(json.dumps(index, sort_keys=True).encode()).hexdigest(),
    }
    return index, meta


def _lookup_general_rank(freq_index: dict[str, int], lemma: str, reading: str) -> int | None:
    if not freq_index:
        return None
    full_key = target_identity(lemma, reading)
    if full_key in freq_index:
        return freq_index[full_key]
    lemma_key = normalize_key(lemma)
    if lemma_key in freq_index:
        return freq_index[lemma_key]
    return None
