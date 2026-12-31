from pathlib import Path

from backend.episode_links import episode_player_url
from backend.repositories.connection import get_db
from backend.repositories.episode_file_query import primary_file_id_sql


def get_library_file_by_id(db_path: Path, file_id: int) -> dict:
    with get_db(db_path) as conn:
        row = conn.execute(
            """
            SELECT id, series_id, episode_id, file_type, path, relative_path, file_exists, is_primary
            FROM library_files
            WHERE id = ?
            """,
            (file_id,),
        ).fetchone()
        return {"found": bool(row), "file": dict(row) if row else None}


def get_episode_playback(db_path: Path, episode_id: int) -> dict:
    return _get_episode_playback(db_path, "e.id = ?", (episode_id,))


def get_series_episode_playback(db_path: Path, series_id: int, episode: str, season: int) -> dict:
    if episode.startswith("key:"):
        return _get_episode_playback(
            db_path, "e.series_id = ? AND e.episode_number IS NULL AND e.normalized_key = ?",
            (series_id, episode.removeprefix("key:")),
        )
    return _get_episode_playback(
        db_path, "e.series_id = ? AND COALESCE(NULLIF(e.season_number, 0), 1) = ? AND e.episode_number = ?",
        (series_id, season, episode),
    )


def subtitle_tracks(conn, episode_id: int):
    tracks = conn.execute(
        """SELECT id, path, path LIKE '%.idx' AS bitmap FROM library_files
           WHERE episode_id = ? AND file_type = 'subtitle' AND file_exists = 1
           ORDER BY is_primary DESC, id""",
        (episode_id,),
    ).fetchall()
    return (
        next((track for track in tracks if not track["bitmap"]), None),
        next((track for track in tracks if track["bitmap"]), None),
    )


def _get_episode_playback(db_path: Path, match: str, params: tuple) -> dict:
    with get_db(db_path, immediate=True) as conn:
        row = conn.execute(
            f"""
            SELECT e.id AS episode_id, e.title AS episode_title, e.duration_seconds,
                   e.episode_number, e.season_number, e.normalized_key,
                   s.id AS series_id, s.title AS series_title,
                   COALESCE(wp.current_time_seconds, 0) AS current_time_seconds,
                   ({primary_file_id_sql("video")}) AS video_file_id,
                   ({primary_file_id_sql("subtitle")}) AS subtitle_file_id
            FROM episodes e
            JOIN series s ON s.id = e.series_id
            LEFT JOIN watch_progress wp ON wp.episode_id = e.id
            WHERE {match}
            """,
            params,
        ).fetchone()
        if not row:
            return {"found": False, "playback": None}
        if not row["video_file_id"]:
            return {"found": True, "playback": None, "error": "Video file is missing for this episode"}

        subtitle_file_id = row["subtitle_file_id"]
        text, bitmap = subtitle_tracks(conn, row["episode_id"])
        text_id = text["id"] if text else None
        # A read alone must not disable writes by the active player.
        epoch = conn.execute(
            """INSERT INTO progress_sessions (episode_id, issued) VALUES (?, 1)
               ON CONFLICT(episode_id) DO UPDATE SET issued = issued + 1
               RETURNING issued""",
            (row["episode_id"],),
        ).fetchone()[0]
        return {
            "found": True,
            "playback": {
                "episodeId": row["episode_id"],
                "progressEpoch": epoch,
                "seriesId": row["series_id"],
                "playerUrl": episode_player_url(row["series_id"], row),
                "seriesTitle": row["series_title"],
                "episodeTitle": row["episode_title"],
                "durationSeconds": row["duration_seconds"],
                "currentTimeSeconds": float(row["current_time_seconds"] or 0),
                "videoFileId": row["video_file_id"],
                "subtitleFileId": subtitle_file_id,
                "videoUrl": f"/library/file/{row['video_file_id']}",
                "subtitleUrl": f"/library/file/{text_id}" if text_id else None,
                "vobSubUrl": f"/library/file/{bitmap['id']}" if bitmap else None,
                "preferVobSub": bool(bitmap and bitmap["id"] == subtitle_file_id),
            },
        }


def save_episode_progress(
    db_path: Path,
    episode_id: int,
    current_time_seconds: float,
    duration_seconds: float | None,
    watched_delta_seconds: float,
    completed: bool,
    progress_epoch: int = 0,
    sequence: int = 0,
    session_watched: float = 0,
) -> dict:
    current_time_seconds = max(0.0, float(current_time_seconds or 0))
    watched_delta_seconds = max(0.0, float(watched_delta_seconds or 0))
    duration_seconds = None if duration_seconds is None else max(0.0, float(duration_seconds or 0))
    with get_db(db_path, immediate=True) as conn:
        if not conn.execute("SELECT id FROM episodes WHERE id = ?", (episode_id,)).fetchone():
            return {"found": False, "progress": None}
        session = conn.execute("SELECT * FROM progress_sessions WHERE episode_id = ?", (episode_id,)).fetchone()
        if progress_epoch > (session["issued"] if session else 0) or (session and progress_epoch < session["active"]):
            return {"found": True, "stale": True}
        if progress_epoch:
            same = progress_epoch == session["active"]
            if same and sequence <= session["sequence"]:
                return {"found": True, "progress": _progress(conn, episode_id)}
            # Cumulative within an epoch, even when a beacon overtakes a POST
            # or a timed-out request committed despite the missing response.
            watched_delta_seconds = session_watched - (session["watched"] if same else 0)
            if watched_delta_seconds < 0:
                return {"found": True, "stale": True}
            conn.execute(
                "UPDATE progress_sessions SET active=?, sequence=?, watched=? WHERE episode_id=?",
                (progress_epoch, sequence, session_watched, episode_id),
            )
        conn.execute(
            """
            INSERT INTO watch_progress(
                episode_id, current_time_seconds, duration_seconds, watched_seconds, completed, last_watched_at
            )
            VALUES(?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(episode_id) DO UPDATE SET
                current_time_seconds = excluded.current_time_seconds,
                duration_seconds = COALESCE(excluded.duration_seconds, watch_progress.duration_seconds),
                watched_seconds = watch_progress.watched_seconds + excluded.watched_seconds,
                completed = CASE WHEN excluded.completed = 1 THEN 1 ELSE watch_progress.completed END,
                last_watched_at = CURRENT_TIMESTAMP
            """,
            (episode_id, current_time_seconds, duration_seconds, watched_delta_seconds, int(completed)),
        )
        return {"found": True, "progress": _progress(conn, episode_id)}


def _progress(conn, episode_id):
    return dict(conn.execute(
        "SELECT episode_id, current_time_seconds, duration_seconds, watched_seconds, completed, last_watched_at "
        "FROM watch_progress WHERE episode_id = ?",
        (episode_id,),
    ).fetchone())


def set_episode_completed(db_path: Path, episode_id: int, completed: bool) -> dict:
    with get_db(db_path) as conn:
        episode = conn.execute("SELECT id, duration_seconds FROM episodes WHERE id = ?", (episode_id,)).fetchone()
        if not episode:
            return {"found": False, "progress": None}
        conn.execute(
            """
            INSERT INTO watch_progress(
                episode_id, current_time_seconds, duration_seconds, watched_seconds, completed, last_watched_at
            )
            VALUES(?, 0, ?, 0, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(episode_id) DO UPDATE SET completed = excluded.completed, last_watched_at = CURRENT_TIMESTAMP
            """,
            (episode_id, episode["duration_seconds"], int(completed)),
        )
        return {"found": True, "progress": _progress(conn, episode_id)}
