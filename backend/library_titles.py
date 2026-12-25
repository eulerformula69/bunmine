"""Resolve older covers by provider ID, without sending folder names."""
import re
from pathlib import Path

from backend.library_cover_search import _anilist_request, get_json
from backend.repositories.connection import get_db


def _lookup(source, ids):
    if source == "kitsu":
        item = get_json(f"https://kitsu.io/api/edge/anime/{ids[0]}",
                        headers={"Accept": "application/vnd.api+json", "User-Agent": "Bunmine/1.0"})
        titles = item["data"]["attributes"]["titles"]
        return {ids[0]: (titles.get("ja_jp"), titles.get("en") or titles.get("en_us"), titles.get("en_jp"))}
    result = _anilist_request({
        "query": """query ($ids: [Int]) {
            Page(perPage: 50) { media(type: ANIME, id_in: $ids) { id title { native english romaji } } }
        }""",
        "variables": {"ids": ids},
    })
    return {item["id"]: tuple(item["title"].get(key) for key in ("native", "english", "romaji"))
            for item in result["data"]["Page"]["media"]}


def fill_missing_titles(db_path):
    with get_db(db_path) as conn:
        rows = conn.execute(
            """SELECT f.id, f.path FROM series s JOIN library_files f ON s.cover_file_id=f.id
               WHERE s.native_title IS NULL AND s.english_title IS NULL AND s.romaji_title IS NULL"""
        ).fetchall()
    groups = {"anilist": {}, "kitsu": {}}
    for row in rows:
        match = re.fullmatch(r"series_\d+_(anilist|kitsu)_(\d+)", Path(row["path"]).stem)
        if match:
            groups[match[1]].setdefault(int(match[2]), []).append(row["id"])
    updated = failed = 0
    for source, mapping in groups.items():
        size = 50 if source == "anilist" else 1
        for offset in range(0, len(mapping), size):
            ids = list(mapping)[offset:offset + size]
            try:
                titles = _lookup(source, ids)
            except (OSError, ValueError, KeyError, TypeError, AttributeError):
                failed += len(ids)
                continue
            with get_db(db_path) as conn:
                for key in ids:
                    values = titles.get(key)
                    if not values or not any(values):
                        failed += 1
                        continue
                    for cover_id in mapping[key]:
                        updated += conn.execute(
                            """UPDATE series SET native_title=?, english_title=?, romaji_title=?
                               WHERE cover_file_id=? AND native_title IS NULL
                               AND english_title IS NULL AND romaji_title IS NULL""",
                            (*values, cover_id),
                        ).rowcount
    return {"updated": updated, "failed": failed}
