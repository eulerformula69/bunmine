from backend import library_titles
from backend.repositories.connection import get_db
from backend.repositories.library_repository import init_library_db, get_library_series_detail, get_library_series_list


def test_recover_titles_after_provider_failure(tmp_path, monkeypatch):
    path = tmp_path / "library.db"
    init_library_db(path)
    with get_db(path) as conn:
        for i, provider in enumerate(("anilist", "kitsu"), 1):
            conn.execute("INSERT INTO series(id, title, normalized_title, cover_file_id) VALUES(?,?,?,?)",
                         (i, str(i), str(i), i))
            conn.execute("""INSERT INTO library_files(id, series_id, file_type, path, relative_path)
                            VALUES(?, ?, 'cover', ?, ?)""", (i, i, f"series_{i}_{provider}_42.jpg", str(i)))

    def offline(*args, **kwargs):
        raise TimeoutError()

    monkeypatch.setattr(library_titles, "get_json", offline)
    monkeypatch.setattr(library_titles, "_anilist_request", lambda _: {
        "data": {"Page": {"media": [{"id": 42, "title": {"native": "映画"}}]}}
    })
    assert library_titles.fill_missing_titles(path) == {"updated": 1, "failed": 1}
    monkeypatch.setattr(library_titles, "get_json", lambda *a, **kw: {
        "data": {"attributes": {"titles": {"ja_jp": "日本語"}}}
    })
    assert library_titles.fill_missing_titles(path) == {"updated": 1, "failed": 0}
    assert library_titles.fill_missing_titles(path) == {"updated": 0, "failed": 0}
    assert [s["nativeTitle"] for s in get_library_series_list(path)] == ["映画", "日本語"]
    series = get_library_series_detail(path, 2)["series"]
    assert series["title"] == "2"
    assert series["nativeTitle"] == "日本語"
