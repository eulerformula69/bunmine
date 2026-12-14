import re
from datetime import date
from itertools import chain
from pathlib import Path

import pysubs2

from backend.repositories.connection import get_db
from backend.repositories.episode_file_query import primary_file_id_sql
from backend.services.anki_highlight_store import (
    read_anki_highlight_settings,
    read_known_anki_data,
    read_words_file,
    known_basic_words_path,
)
from backend.services.japanese_analysis_service import tokenize, token_candidates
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


def _analyze_subtitles(files: list[dict]):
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
                    "episodeId": item["episodeId"], "episode": item["episode"],
                    "start": start, "end": max(start, cue.end / 1000), "sentence": sentence,
                    "tokens": [_report_token(token) for token in tokenize(sentence)],
                }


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
