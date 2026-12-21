"""Shared subtitle analysis and vocabulary inputs for analytical services."""
import hashlib
import json
import re
from importlib.metadata import version
from pathlib import Path

import pysubs2

from backend.repositories.subtitle_analysis_repository import text_subtitle_sources
from backend.settings import Settings
from backend.services.anki_highlight_store import (
    read_known_anki_data, read_words_file, known_basic_words_path, write_json_atomic,
)
from backend.services.japanese_analysis_service import (
    ANALYSIS_VERSION, analysis_units, dictionary_version, tokenize, token_candidates,
)
from backend.services.anki_readings import vocabulary_index
from backend.text_processing import strip_html


class VocabularyReportError(ValueError):
    pass


def _report_token(token: dict) -> dict:
    pos, detail = token["pos"]
    return {
        "surface": token["surface"],
        "role": token["role"],
        "basic": token["dict"],
        "reading": token["reading"],
        "pos": "記号" if pos in {"補助記号", "空白"} else pos,
        "posDetail": "数" if detail == "数詞" else detail,
        "position": token["start"],
        "candidates": token_candidates(token),
    }


def analyze_subtitles(files: list[dict], *, coverage=False):
    for item in files:
        try:
            extension = Path(item["path"]).suffix.lower().removeprefix(".")
            format_name = extension if extension in {"srt", "vtt", "ass", "ssa"} else None
            subtitles = pysubs2.load(item["path"], encoding="utf-8-sig", format_=format_name)
        except (OSError, UnicodeError, pysubs2.Pysubs2Error) as error:
            raise VocabularyReportError(f"Could not read subtitles: {Path(item['path']).name}") from error

        for cue in subtitles:
            if not cue.is_text:
                continue
            sentence = strip_html(re.sub(r"<br\s*/?>", "\n", cue.plaintext, flags=re.I), decode_entities=False).strip()
            if sentence:
                start = max(0, cue.start) / 1000
                yield {
                    **({} if coverage else {"units": analysis_units(sentence)}),
                    "episodeId": item["episodeId"], "episode": item["episode"],
                    "start": start, "end": max(start, cue.end / 1000), "sentence": sentence,
                    "tokens": (
                        analysis_units(sentence) if coverage else [_report_token(token) for token in tokenize(sentence)]
                    ),
                }


def analysis_revision():
    return f"{ANALYSIS_VERSION}:{dictionary_version()}:{version('SudachiPy')}"


def coverage_words(settings, *, known_data=None):
    if known_data is None:
        known_data = read_known_anki_data(settings)
    return vocabulary_index(known_data.get("words", {}),
                            read_words_file(known_basic_words_path(settings)))


def cached_cues(settings, files):
    for item in files:
        path = Path(item["path"])
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        key = hashlib.sha256(f"coverage-v2:{analysis_revision()}:{digest}:{path.suffix.lower()}".encode()).hexdigest()
        cache = settings.data_dir / "coverage-cache" / f"{key}.json"
        try:
            rows = json.loads(cache.read_text(encoding="utf-8"))
            if not isinstance(rows, list):
                raise ValueError("Invalid cache")
        except (OSError, ValueError):
            rows = list(analyze_subtitles([item], coverage=True))
            write_json_atomic(cache, rows)
        for row in rows:
            yield {**row, "episodeId": item["episodeId"], "episode": item["episode"]}


def coverage_sources(settings: Settings, series_id: int):
    series, eligible, files = text_subtitle_sources(settings.library_db_path, series_id)
    if series is None:
        raise VocabularyReportError("Series not found")
    files = [{key: value for key, value in item.items() if key != "trackId"} for item in files]
    if not files:
        raise VocabularyReportError("No text subtitle tracks available. VobSub requires a text transcription.")
    return series, eligible, files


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
