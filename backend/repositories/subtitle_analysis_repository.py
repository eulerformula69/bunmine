from pathlib import Path

from backend.repositories.connection import get_db
from backend.repositories.playback_repository import subtitle_tracks


def text_subtitle_sources(db_path: Path, series_id: int, episode_ids: list[int] | None = None):
    with get_db(db_path) as conn:
        series = conn.execute("SELECT id, title FROM series WHERE id=?", (series_id,)).fetchone()
        if not series:
            return None, [], []
        if episode_ids:
            placeholders = ",".join("?" for _ in episode_ids)
            episodes = conn.execute(
                f"""SELECT id, title, episode_number FROM episodes
                    WHERE series_id=? AND is_ignored=0 AND id IN ({placeholders})
                    ORDER BY COALESCE(season_number,1), episode_number, id""",
                (series_id, *episode_ids),
            ).fetchall()
        else:
            episodes = conn.execute(
                """SELECT id, title, episode_number FROM episodes
                   WHERE series_id=? AND is_ignored=0
                   ORDER BY COALESCE(season_number,1), episode_number, id""",
                (series_id,),
            ).fetchall()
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
