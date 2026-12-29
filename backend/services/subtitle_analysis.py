"""Shared subtitle analysis and vocabulary inputs for analytical services."""
import hashlib
import json
import re
from importlib.metadata import version
from functools import lru_cache
from pathlib import Path

import pysubs2

from backend.services.analysis_memory import read_morphology
from backend.services.job_service import check_cancelled
from backend.repositories.subtitle_analysis_repository import text_subtitle_sources
from backend.settings import Settings
from backend.services.anki_highlight_store import (
    read_known_anki_data, read_words_file, known_basic_words_path, write_json_atomic,
)
from backend.services.japanese_analysis_service import (
    ANALYSIS_VERSION, analysis_units, dictionary_version,
)
from backend.services.anki_readings import vocabulary_index
from backend.text_processing import strip_html


class VocabularyReportError(ValueError):
    pass


@lru_cache(maxsize=1)
def analysis_revision():
    return f"{ANALYSIS_VERSION}:{dictionary_version()}:{version('SudachiPy')}"


def coverage_words(settings, *, known_data=None):
    if known_data is None:
        known_data = read_known_anki_data(settings)
    return vocabulary_index(known_data.get("words", {}),
                            read_words_file(known_basic_words_path(settings)))


def _parse_cues(path, content):
    extension = path.suffix.lower().removeprefix(".")
    format_name = extension if extension in {"srt", "vtt", "ass", "ssa"} else None
    try:
        subtitles = pysubs2.SSAFile.from_string(content.decode("utf-8-sig"), format_=format_name)
    except (UnicodeError, pysubs2.Pysubs2Error) as error:
        raise VocabularyReportError(f"Could not read subtitles: {path.name}") from error
    for cue in subtitles:
        check_cancelled()
        if not cue.is_text:
            continue
        sentence = strip_html(re.sub(r"<br\s*/?>", "\n", cue.plaintext, flags=re.I), decode_entities=False).strip()
        if sentence:
            start = max(0, cue.start) / 1000
            yield {"start": start, "end": max(start, cue.end / 1000),
                   "sentence": sentence, "tokens": analysis_units(sentence)}


def morphology_filename(path, content):
    digest = hashlib.sha256(content).hexdigest()
    key = hashlib.sha256(f"coverage-v2:{analysis_revision()}:{digest}:{path.suffix.lower()}".encode()).hexdigest()
    return f"{key}.json"


def cached_cues(settings, files):
    for item in files:
        check_cancelled()
        path = Path(item["path"])
        content = path.read_bytes()
        cache = settings.data_dir / "coverage-cache" / morphology_filename(path, content)
        try:
            rows = read_morphology(cache)
        except (OSError, ValueError):
            rows = list(_parse_cues(path, content))
            write_json_atomic(cache, rows, compact=True)
        for row in rows:
            yield {**row, "episodeId": item["episodeId"], "episode": item["episode"]}


def validate_episode_ids(value):
    if (not isinstance(value, list) or not value or any(type(i) is not int or i <= 0 for i in value)
            or len(set(value)) != len(value)):
        raise VocabularyReportError("episodeIds must be a nonempty list of distinct positive integers")
    return value


def scoped_sources(settings: Settings, series_id: int, episode_ids=None, *, legacy_order=False):
    if episode_ids is not None:
        validate_episode_ids(episode_ids)
    series, eligible, files = text_subtitle_sources(
        settings.library_db_path, series_id, episode_ids, legacy_order=legacy_order,
    )
    if series is None:
        raise VocabularyReportError("Series not found")
    if episode_ids is not None and len(eligible) != len(episode_ids):
        raise VocabularyReportError("Selected episodes are no longer available for this series; review the selection")
    if episode_ids is None and not files:
        raise VocabularyReportError("No text subtitle tracks available. VobSub requires a text transcription.")
    return dict(series), eligible, files


def coverage_sources(settings: Settings, series_id: int):
    series, eligible, files = scoped_sources(settings, series_id, legacy_order=True)
    return series, eligible, [{k: v for k, v in item.items() if k != "trackId"} for item in files]


def coverage_input_revision(eligible, files, words, ignored_names=()):
    fingerprints = []
    for item in files:
        path = Path(item["path"])
        stat = path.stat()
        fingerprints.append([
            item["episodeId"], item["episode"], str(path), stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns,
        ])
    payload = json.dumps(["coverage-v5", analysis_revision(), sorted(eligible), fingerprints, words, ignored_names],
                         ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(payload.encode()).hexdigest()
