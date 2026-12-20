import hashlib
import json
import re
from datetime import date
from itertools import chain
from importlib.metadata import version
from pathlib import Path

import pysubs2

from backend.repositories.connection import get_db
from backend.repositories.playback_repository import subtitle_tracks
from backend.repositories.episode_file_query import primary_file_id_sql
from backend.services.anki_highlight_store import (
    read_anki_highlight_settings,
    read_known_anki_data,
    read_words_file,
    known_basic_words_path,
    write_json_atomic,
)
from backend.services.japanese_analysis_service import (
    ANALYSIS_VERSION, analysis_units, dictionary_version, tokenize, token_candidates,
)
from backend.services.anki_readings import vocabulary_index
from backend.services.vocabulary_coverage import calculate_coverage
from backend.services.series_names import read_series_names
from backend.services.vocabulary_report_model import STATUSES, build_report_rows, pick_sentence
from backend.services.vocabulary_report_workbook import create_workbook
from backend.settings import Settings
from backend.text_processing import strip_html


class VocabularyReportError(ValueError):
    pass


def safe_report_filename(title: str) -> str:
    safe = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", title).strip(" ._") or "series"
    return f"{safe[:100]}_vocabulary_report_{date.today().isoformat()}.xlsx"


def _series_files(settings: Settings, series_id: int):
    with get_db(settings.library_db_path) as conn:
        series = conn.execute("SELECT id, title FROM series WHERE id=?", (series_id,)).fetchone()
        if not series:
            raise VocabularyReportError("Series not found")
        episodes = conn.execute(
            f"""SELECT e.id, e.title, e.episode_number, lf.path FROM episodes e
            LEFT JOIN library_files lf ON lf.id=({primary_file_id_sql("subtitle")})
            WHERE e.series_id=? ORDER BY COALESCE(e.season_number,1), e.episode_number, e.id""",
            (series_id,),
        ).fetchall()
    if not episodes:
        raise VocabularyReportError("Series has no episodes")
    files = [
        {"episodeId": row["id"], "episode": row["title"] or f"Episode {row['episode_number']}", "path": row["path"]}
        for row in episodes
        if row["path"] and Path(row["path"]).is_file()
    ]
    if not files:
        raise VocabularyReportError("Series has no available subtitles")
    return dict(series), files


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


def _analyze_subtitles(files: list[dict], *, coverage=False):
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


def _coverage_sources(settings: Settings, series_id: int):
    with get_db(settings.library_db_path) as conn:
        series = conn.execute("SELECT id, title FROM series WHERE id=?", (series_id,)).fetchone()
        if not series:
            raise VocabularyReportError("Series not found")
        episodes = conn.execute(
            """SELECT id, title, episode_number FROM episodes WHERE series_id=? AND is_ignored=0
               ORDER BY COALESCE(season_number,1), episode_number, id""", (series_id,)
        ).fetchall()
        eligible = [row["id"] for row in episodes]
        files = []
        for row in episodes:
            text, _ = subtitle_tracks(conn, row["id"])
            if text and Path(text["path"]).is_file():
                files.append({
                    "episodeId": row["id"],
                    "episode": row["title"] or f"Episode {row['episode_number']}",
                    "path": text["path"],
                })
    if not files:
        raise VocabularyReportError("No text subtitle tracks available. VobSub requires a text transcription.")
    return series, eligible, files


def _analysis_revision():
    return f"{ANALYSIS_VERSION}:{dictionary_version()}:{version('SudachiPy')}"


def _coverage_words(settings):
    return vocabulary_index(read_known_anki_data(settings).get("words", {}),
                            read_words_file(known_basic_words_path(settings)))


def _coverage_revision(eligible, files, words, ignored_names=()):
    fingerprints = []
    for item in files:
        path = Path(item["path"])
        stat = path.stat()
        fingerprints.append([
            item["episodeId"], item["episode"], str(path), stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns,
        ])
    payload = json.dumps(["coverage-v5", _analysis_revision(), sorted(eligible), fingerprints, words, ignored_names],
                         ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(payload.encode()).hexdigest()


def coverage_revision(settings: Settings, series_id: int) -> dict:
    _, eligible, files = _coverage_sources(settings, series_id)
    revision = _coverage_revision(
        eligible, files, _coverage_words(settings), read_series_names(settings, series_id),
    )
    return {"ok": True, "revision": revision}


def collect_coverage_cues(settings: Settings, series_id: int) -> dict:
    series, eligible, files = _coverage_sources(settings, series_id)
    words = _coverage_words(settings)
    ignored_names = read_series_names(settings, series_id)
    revision = _coverage_revision(eligible, files, words, ignored_names)
    summary = calculate_coverage(_cached_cues(settings, files), *words, ignored_names=ignored_names)
    if revision != coverage_revision(settings, series_id)["revision"]:
        raise VocabularyReportError("Subtitles or vocabulary changed during analysis; please refresh")
    return {
        "ok": True, "seriesId": series_id, "title": series["title"],
        "episodeCount": len(eligible), "subtitleEpisodeCount": len(files),
        **summary, "revision": revision,
    }


def _cached_cues(settings, files):
    for item in files:
        path = Path(item["path"])
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        key = hashlib.sha256(f"coverage-v2:{_analysis_revision()}:{digest}:{path.suffix.lower()}".encode()).hexdigest()
        cache = settings.data_dir / "coverage-cache" / f"{key}.json"
        try:
            rows = json.loads(cache.read_text(encoding="utf-8"))
            if not isinstance(rows, list):
                raise ValueError("Invalid cache")
        except (OSError, ValueError):
            rows = list(_analyze_subtitles([item], coverage=True))
            write_json_atomic(cache, rows)
        for row in rows:
            yield {**row, "episodeId": item["episodeId"], "episode": item["episode"]}


def generate_vocabulary_report(settings: Settings, series_id: int, payload: dict):
    statuses = set(payload.get("statuses") or [])
    sheets = payload.get("sheets") if isinstance(payload.get("sheets"), dict) else {}
    if not statuses or not statuses <= STATUSES:
        raise VocabularyReportError("Select at least one valid status")
    if not any(sheets.get(name) for name in ("summary", "occurrences", "statistics")):
        raise VocabularyReportError("Select at least one sheet")
    series, files = _series_files(settings, series_id)
    cues = _analyze_subtitles(files)
    first = next(cues, None)
    if first is None:
        raise VocabularyReportError("Subtitles contain no text")
    cache = read_known_anki_data(settings)
    known = cache.get("words", {})
    highlight_settings = read_anki_highlight_settings(settings)
    sentence_fields = highlight_settings.get("sentenceFields") or [
        "Sentence",
        "Example",
        "ExpressionSentence",
        "Context",
    ]
    for info in known.values():
        if isinstance(info, dict) and not info.get("sentence"):
            info["sentence"] = pick_sentence(info.get("fields", {}), sentence_fields)
    known_basic = set(read_words_file(known_basic_words_path(settings)))
    summary, occurrences, totals = build_report_rows(
        series["title"],
        chain((first,), cues),
        known,
        known_basic,
        statuses,
        include_particles=bool(payload.get("includeParticles")),
        include_auxiliary_forms=bool(payload.get("includeAuxiliaryForms")),
    )
    return create_workbook(summary, occurrences, totals, sheets), safe_report_filename(series["title"])
