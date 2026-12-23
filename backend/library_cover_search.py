import logging
import urllib.parse
import time
from email.utils import parsedate_to_datetime
from threading import Lock
from urllib.error import HTTPError, URLError
from backend.http_client import get_json, post_json


logger = logging.getLogger(__name__)


def search_kitsu_covers(query: str) -> list[dict]:
    params = urllib.parse.urlencode({"filter[text]": query, "page[limit]": 8})
    data = get_json(
        f"https://kitsu.io/api/edge/anime?{params}",
        headers={"Accept": "application/vnd.api+json", "User-Agent": "Bunmine/1.0"},
    )
    if not isinstance(data.get("data"), list):
        raise ValueError("Kitsu returned an invalid search response")
    results = []
    for item in data["data"]:
        attributes = item.get("attributes") or {}
        poster = attributes.get("posterImage") or {}
        cover_url = poster.get("large") or poster.get("original") or poster.get("medium")
        if not cover_url:
            continue
        titles = attributes.get("titles") or {}
        results.append(
            {
                "source": "kitsu",
                "externalId": item["id"],
                "title": titles.get("en_jp") or attributes.get("canonicalTitle") or "",
                "englishTitle": titles.get("en") or titles.get("en_us"),
                "nativeTitle": titles.get("ja_jp"),
                "preferredTitle": attributes.get("canonicalTitle"),
                "coverUrl": cover_url,
                "siteUrl": f"https://kitsu.app/anime/{item['id']}",
                "format": attributes.get("subtype"),
                "seasonYear": (attributes.get("startDate") or "")[:4] or None,
                "episodes": attributes.get("episodeCount"),
            }
        )
    return results


def search_covers(query: str) -> list[dict]:
    query = str(query or "").strip()
    if not query:
        return []
    failures = 0
    for name, search in (("AniList", search_anilist_covers), ("Kitsu", search_kitsu_covers)):
        try:
            results = search(query)
            if results:
                return results
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            failures += 1
            logger.warning("Cover provider %s failed", name, exc_info=True)
    if failures:
        raise RuntimeError("Cover search is temporarily unavailable. Please try again later.")
    return []


ANILIST_GRAPHQL_URL = "https://graphql.anilist.co"

ANILIST_SEARCH_QUERY = """
query ($search: String!) {
  Page(page: 1, perPage: 8) {
    media(type: ANIME, search: $search, sort: SEARCH_MATCH) {
      id
      title {
        romaji
        english
        native
        userPreferred
      }
      coverImage {
        large
        extraLarge
      }
      format
      seasonYear
      episodes
      siteUrl
    }
  }
}
"""


_anilist_lock = Lock()
_next_request = 0.0


def _retry_delay(header, fallback):
    if header:
        try:
            return max(0, int(header))
        except ValueError:
            try:
                return max(0, parsedate_to_datetime(header).timestamp() - time.time())
            except (TypeError, ValueError, OverflowError):
                pass
    return fallback


def _anilist_request(payload):
    global _next_request
    attempt = 0
    while True:
        with _anilist_lock:
            wait = _next_request - time.monotonic()
            if wait > 8:
                raise TimeoutError("AniList is cooling down")
            if wait > 0:
                time.sleep(wait)
            _next_request = time.monotonic() + 2
            delay = 2 ** (attempt + 1)
            try:
                return post_json(ANILIST_GRAPHQL_URL, payload, timeout=12, max_bytes=16 * 1024 * 1024)
            except HTTPError as exc:
                exc.close()
                if exc.code not in {429, 500, 502, 503, 504}:
                    raise
                delay = _retry_delay((exc.headers or {}).get("Retry-After"), delay)
                _next_request = max(_next_request, time.monotonic() + delay)
                if attempt == 2 or delay > 8:
                    raise
            except (URLError, TimeoutError, ConnectionError):
                if attempt == 2:
                    raise
                _next_request = time.monotonic() + delay
        attempt += 1


def search_anilist_covers(query: str) -> list[dict]:
    query = str(query or "").strip()
    if not query:
        return []
    payload = {"query": ANILIST_SEARCH_QUERY, "variables": {"search": query}}
    data = _anilist_request(payload)
    if data.get("errors") or not isinstance(data.get("data"), dict):
        raise ValueError("AniList returned an invalid search response")
    media_items = data["data"].get("Page", {}).get("media", [])

    results = []
    for item in media_items:
        title = item.get("title") or {}
        cover = item.get("coverImage") or {}
        cover_url = cover.get("extraLarge") or cover.get("large")
        if not cover_url:
            continue
        results.append(
            {
                "source": "anilist",
                "externalId": item.get("id"),
                "title": title.get("romaji") or title.get("userPreferred") or title.get("english") or "",
                "englishTitle": title.get("english"),
                "nativeTitle": title.get("native"),
                "preferredTitle": title.get("userPreferred"),
                "coverUrl": cover_url,
                "siteUrl": item.get("siteUrl"),
                "format": item.get("format"),
                "seasonYear": item.get("seasonYear"),
                "episodes": item.get("episodes"),
            }
        )
    return results
