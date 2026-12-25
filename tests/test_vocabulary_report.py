from urllib.parse import parse_qs, urlsplit

import pytest

from backend.app import create_app
from backend.routes import vocabulary_report_routes


@pytest.mark.parametrize(("title", "has_second_adaptation", "expected"), [
    ("Kanon", False, {"status": "ok", "difficulty": 1.24, "uniqueWords": 5000, "speechSpeed": 250}),
    ("Kanon S01", False, {"status": "ok", "difficulty": 1.24, "uniqueWords": 5000, "speechSpeed": 250}),
    ("Kanon S02", False, {"status": "not_found"}),
    ("Kanon", True, {"status": "not_found"}),
    ("Kanon (2006)", True, {"status": "ok", "difficulty": 1.24, "uniqueWords": 5000, "speechSpeed": 250}),
])
def test_jiten_matches_year_qualified_anime(monkeypatch, title, has_second_adaptation, expected):
    remake = {
        "deckId": 49607, "mediaType": 1, "englishTitle": "Kanon (2006)",
        "difficulty": 1, "difficultyRaw": 1.24, "uniqueWordCount": 5000, "speechSpeed": 250,
    }
    rows = [
        {"mediaType": 1, "romajiTitle": "Magical Star Kanon 100%"},
        {"mediaType": 9, "englishTitle": "Kanon (1999)"},
        remake,
    ]
    if has_second_adaptation:
        rows.append({"mediaType": 1, "englishTitle": "Kanon (2002)"})

    def get_json(url, **options):
        if "/get-media-decks?" in url:
            params = parse_qs(urlsplit(url).query)
            assert params["mediaType"] == ["1"]
            return {"data": rows if params["titleFilter"][0] in {"Kanon", "Kanon (2006)"} else []}
        assert url.endswith("/49607/detail")
        return {"data": {"mainDeck": remake}}

    monkeypatch.setattr(vocabulary_report_routes, "get_json", get_json)
    monkeypatch.setattr(vocabulary_report_routes, "_jiten_cache", {})
    response = create_app(initialize=False).test_client().get("/library/jiten", query_string={"title": title})
    assert response.status_code == 200
    assert response.json == {"ok": True, **expected}
