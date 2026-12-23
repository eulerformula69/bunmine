from types import SimpleNamespace
from urllib.error import HTTPError

import pytest

from backend import library_cover_search as covers


def test_anilist_retries_and_spaces_searches(monkeypatch):
    now = [0]
    calls = []
    outcomes = [429, 503, 200, 200, 400, 429]

    def request(*args, **kwargs):
        calls.append(now[0])
        code = outcomes.pop(0)
        if code != 200:
            headers = {"Retry-After": "5" if outcomes else "60"} if code == 429 else {}
            raise HTTPError("url", code, "", headers, None)
        return {"data": {"Page": {"media": []}}}

    def sleep(seconds):
        now[0] += seconds

    monkeypatch.setattr(covers, "time", SimpleNamespace(monotonic=lambda: now[0], sleep=sleep))
    monkeypatch.setattr(covers, "_next_request", 0)
    monkeypatch.setattr(covers, "post_json", request)
    assert covers.search_anilist_covers("first") == []
    assert covers.search_anilist_covers("second") == []
    with pytest.raises(HTTPError):
        covers.search_anilist_covers("bad")
    with pytest.raises(HTTPError):
        covers.search_anilist_covers("limited")
    with pytest.raises(TimeoutError):
        covers.search_anilist_covers("cooldown")
    assert calls == [0, 5, 9, 11, 13, 15]
