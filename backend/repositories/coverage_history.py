"""Keep one observation per consecutive coverage revision."""
import logging
import sqlite3

from backend.repositories.connection import get_db


def latest_observation(settings, series):
    try:
        with get_db(settings.library_db_path) as db:
            row = db.execute(
                "SELECT observed_at FROM coverage_history WHERE series_id=? ORDER BY id DESC LIMIT 1",
                (series,),
            ).fetchone()
            return row[0] if row else None
    except sqlite3.Error:
        return None


def with_history(settings, result):
    total = result["total"]
    series = result["seriesId"]
    # Reindexing a track changes provenance, not the difficulty observation.
    revision = result["analysisRevision"]
    try:
        with get_db(settings.library_db_path, immediate=True) as db:
            last = db.execute(
                "SELECT revision FROM coverage_history WHERE series_id=? ORDER BY id DESC LIMIT 1",
                (series,),
            ).fetchone()
            if total["total"] and (not last or last["revision"] != revision):
                db.execute(
                    """INSERT INTO coverage_history
                       (series_id, revision, source, known, total, complete, cues, episodes)
                       VALUES (?, ?, ?, ?, ?, ?, ?, ?)""",
                    (series, revision, result["sourceRevision"], total["known"], total["total"],
                     total["bins"][0], sum(total["bins"]), result["subtitleEpisodeCount"]),
                )
            history = db.execute(
                """SELECT observed_at AS date, source, known, total, complete, cues, episodes
                   FROM coverage_history WHERE series_id=? ORDER BY id DESC""", (series,),
            ).fetchall()
        return {**result, "history": [dict(row) for row in history]}
    except sqlite3.Error:
        logging.getLogger(__name__).warning("Could not save coverage history", exc_info=True)
        return {**result, "history": None}
