from sqlite3 import Row
from urllib.parse import urlencode


def episode_player_url(series_id: int, episode: Row) -> str:
    number = episode["episode_number"]
    episode_id = f"key:{episode['normalized_key']}" if number is None else str(number).removesuffix(".0")
    params = {"serialID": series_id, "episodeId": episode_id}
    season = episode["season_number"] or 1
    if season != 1 and number is not None:
        params["season"] = season
    return f"/player?{urlencode(params)}"
