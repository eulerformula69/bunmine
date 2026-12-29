from pathlib import Path

from backend.repositories.connection import get_db
from backend.repositories.episode_file_query import EPISODE_ORDER_SQL
from backend.repositories.playback_repository import subtitle_tracks


def text_subtitle_sources(db_path: Path, series_id: int, episode_ids: list[int] | None = None, *, legacy_order=False):
    with get_db(db_path) as conn:
        series = conn.execute("SELECT id, title FROM series WHERE id=?", (series_id,)).fetchone()
        if not series:
            return None, [], []
        # Positional Preparation plans predate the library's numbered-first order.
        order = "COALESCE(e.season_number,1), e.episode_number, e.id" if legacy_order else EPISODE_ORDER_SQL
        episodes = conn.execute(
            f"""SELECT e.id, e.title, e.episode_number FROM episodes e
                WHERE e.series_id=? AND e.is_ignored=0 ORDER BY {order}""", (series_id,),
        ).fetchall()
        if episode_ids is not None:
            selected = set(episode_ids)
            episodes = [row for row in episodes if row["id"] in selected]
        eligible = [row["id"] for row in episodes]
        files = []
        for row in episodes:
            text, _ = subtitle_tracks(conn, row["id"])
            if text and Path(text["path"]).is_file():
                files.append({
                    "episodeId": row["id"],
                    "episode": row["title"] or f"Episode {row['episode_number']}",
                    "trackId": text["id"],
                    "path": text["path"],
                })
    return series, eligible, files
