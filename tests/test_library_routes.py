from dataclasses import replace
from pathlib import Path
from urllib.parse import urlsplit

import pytest

from flask import Flask

from backend.repositories.connection import get_db
from backend.repositories.library_repository import init_library_db
from backend.repositories.library_repository import refresh_library_file_existence
from backend.routes.library import (
    cover_routes,
    episode_routes,
    file_routes,
    series_routes,
    subtitle_routes,
)


def make_client(tmp_path, temporary_settings):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    media_root.mkdir()
    init_library_db(db_path)

    app = Flask(__name__)
    app.config["SETTINGS"] = replace(
        temporary_settings,
        library_db_path=db_path,
        media_library_dir=media_root,
        allowed_video_extensions={".mkv"},
        allowed_subtitle_extensions={".srt"},
    )
    app.register_blueprint(series_routes.library_series_bp)
    app.register_blueprint(episode_routes.library_episode_bp)
    app.register_blueprint(subtitle_routes.library_subtitle_bp)
    app.register_blueprint(cover_routes.library_cover_bp)
    app.register_blueprint(file_routes.library_file_bp)
    return app.test_client(), db_path, media_root


def test_rename_survives_rescan(tmp_path, temporary_settings):
    from backend.library_scanner import scan_library

    client, db_path, root = make_client(tmp_path, temporary_settings)
    seed_playable_episode(db_path, root)
    url = "/library/series/1/title"
    for _ in range(2):
        assert client.post(url, json={"title": "  Kanon  "}).status_code == 200
    assert client.post(url, json={"title": " "}).status_code == 400
    scan_library(db_path, root, {".mkv"}, {".srt"})
    assert [s["title"] for s in client.get("/library/series").json["series"]] == ["Kanon"]
    detail = client.get("/library/series/1").json
    assert detail["series"]["title"] == "Kanon"
    assert detail["series"]["manualTitle"]
    assert len(detail["episodes"]) == 1


def test_get_does_not_refresh_missing_files(tmp_path, temporary_settings):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    _, _, _, video_path = seed_playable_episode(db_path, media_root)
    video_path.unlink()
    assert client.get("/library/series").json["series"][0]["episodesWithVideo"] == 1
    response = client.post("/library/refresh-files")
    assert response.status_code == 200
    assert response.json["markedMissing"] == 1
    assert client.get("/library/series").json["series"][0]["episodesWithVideo"] == 0


def test_catalog_hides_previously_scanned_series_until_folder_is_unignored(tmp_path, temporary_settings):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    series_id, episode_id, _, video = seed_playable_episode(db_path, media_root)
    with get_db(db_path) as conn:
        conn.execute("INSERT INTO watch_progress(episode_id, completed) VALUES(?, 1)", (episode_id,))
    original = client.get("/library/series").json["series"]
    assert original[0]["completedEpisodes"] == 1
    marker = media_root / ".bunmineignore"
    marker.write_text("Show\n", encoding="utf-8")
    for _ in range(2):
        assert client.get("/library/series").json["series"] == []
    assert video.exists()
    assert client.get(f"/library/series/{series_id}").status_code == 200

    marker.unlink()
    assert client.get("/library/series").json["series"] == original
    (video.parent / ".bunmineignore").touch()
    assert client.get("/library/series").json["series"] == []


def test_refresh_handles_more_than_one_batch(tmp_path, temporary_settings):
    _, db_path, _ = make_client(tmp_path, temporary_settings)
    with get_db(db_path) as conn:
        conn.executemany(
            "INSERT INTO library_files(file_type, path, relative_path) VALUES('video', ?, ?)",
            [(str(tmp_path / f"missing-{index}.mkv"), f"{index}.mkv") for index in range(1201)],
        )
    assert refresh_library_file_existence(db_path) == {"checked": 1201, "markedMissing": 1201}


def test_kitsu_cover_can_be_selected(tmp_path, monkeypatch, temporary_settings):
    client, _, _ = make_client(tmp_path, temporary_settings)
    saved = {}

    def save(**kwargs):
        saved.update(kwargs)
        return {"found": True, "coverFileId": 42}

    monkeypatch.setattr(cover_routes, "save_series_cover", save)
    response = client.post("/library/series/1/cover/select", json={
        "source": "kitsu", "externalId": "1555",
        "coverUrl": "https://media.kitsu.app/anime/poster_images/1555/large.jpg",
    })
    assert response.status_code == 200
    assert response.get_json()["coverFileId"] == 42
    assert saved["source"] == "kitsu"


def seed_playable_episode(db_path, media_root):
    video_path = media_root / "Show" / "Show - 01.mkv"
    video_path.parent.mkdir(parents=True)
    video_path.write_bytes(b"video")
    with get_db(db_path) as conn:
        series_id = conn.execute(
            "INSERT INTO series(title, normalized_title, sort_title) VALUES(?, ?, ?)",
            ("Show", "show", "show"),
        ).lastrowid
        episode_id = conn.execute(
            "INSERT INTO episodes(series_id, normalized_key, title) VALUES(?, ?, ?)",
            (series_id, "show|s1|e1", "Episode 01"),
        ).lastrowid
        file_id = conn.execute(
            """
            INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists, is_primary)
            VALUES(?, ?, 'video', ?, ?, 1, 1)
            """,
            (series_id, episode_id, str(video_path), str(video_path.relative_to(media_root))),
        ).lastrowid
    return series_id, episode_id, file_id, video_path


def test_episode_exclusion_survives_retries_scans_and_can_be_undone(tmp_path, temporary_settings):
    from backend.library_scanner import scan_library
    from backend.library_subtitles import get_missing_subtitle_episode_contexts

    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    show = media_root / "Show"
    show.mkdir()
    video = show / "Show - 01.mkv"
    video.write_bytes(b"video")
    video.with_suffix(".srt").write_text("subtitle")
    bonus = show / "creditless OP.mkv"
    bonus.write_bytes(b"bonus")

    def scan():
        assert scan_library(db_path, media_root, {".mkv"}, {".srt"})["ok"]

    scan()
    series_id = client.get("/library/series").json["series"][0]["id"]
    detail_url = f"/library/series/{series_id}"
    episodes = client.get(detail_url).json["episodes"]
    episode_id = next(item["id"] for item in episodes if item["episodeNumber"] is None)
    url = f"/library/episodes/{episode_id}/ignored"
    assert len(get_missing_subtitle_episode_contexts(db_path, series_id)["episodes"]) == 1
    playback = client.get(f"/library/episodes/{episode_id}/playback").json
    assert client.post(f"/library/episodes/{episode_id}/progress", json={
        "currentTimeSeconds": 30, "sessionWatchedSeconds": 30, "completed": True,
        "progressEpoch": playback["progressEpoch"], "sequence": 1,
    }).status_code == 200
    for _ in range(2):
        assert client.post(url, json={"ignored": True}).status_code == 200
        scan()
        summary = client.get("/library/series").json["series"][0]
        assert summary["episodesCount"] == 1
        assert summary["episodesWithVideo"] == summary["episodesWithSubtitle"] == 1
        assert summary["completedEpisodes"] == summary["watchedSeconds"] == 0
        assert summary["linkStatus"] == "linked"
        detail = client.get(detail_url).json
        assert detail["series"]["episodesCount"] == 1
        assert len(detail["episodes"]) == 2
        ignored = next(item for item in detail["episodes"] if item["id"] == episode_id)
        assert ignored["isIgnored"] is True
        assert ignored["completed"] is True
        assert get_missing_subtitle_episode_contexts(db_path, series_id)["episodes"] == []
        assert bonus.exists()

    assert client.post(url, json={"ignored": False}).status_code == 200
    summary = client.get("/library/series").json["series"][0]
    assert summary["episodesCount"] == 2
    assert summary["completedEpisodes"] == 1
    assert summary["watchedSeconds"] == 30
    assert len(get_missing_subtitle_episode_contexts(db_path, series_id)["episodes"]) == 1


@pytest.mark.parametrize("payload", [{}, {"ignored": "false"}, {"ignored": 1}, [], None])
def test_episode_exclusion_rejects_invalid_input(tmp_path, temporary_settings, payload):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    _, episode_id, _, _ = seed_playable_episode(db_path, media_root)
    assert client.post(f"/library/episodes/{episode_id}/ignored", json=payload).status_code == 400
    assert client.get(f"/library/episodes/{episode_id}/playback").status_code == 200
    assert client.post("/library/episodes/999/ignored", json={"ignored": True}).status_code == 404


def test_episode_exclusion_can_retry_after_failed_write(tmp_path, temporary_settings, monkeypatch):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    series_id, episode_id, _, _ = seed_playable_episode(db_path, media_root)
    url = f"/library/episodes/{episode_id}/ignored"
    real_set = episode_routes.set_episode_ignored

    def fail(*_args):
        raise RuntimeError("write failed")

    monkeypatch.setattr(episode_routes, "set_episode_ignored", fail)
    assert client.post(url, json={"ignored": True}).status_code == 500
    assert client.get(f"/library/series/{series_id}").json["series"]["episodesCount"] == 1
    monkeypatch.setattr(episode_routes, "set_episode_ignored", real_set)
    assert client.post(url, json={"ignored": True}).status_code == 200
    assert client.get(f"/library/series/{series_id}").json["series"]["episodesCount"] == 0


def test_jimaku_download_returns_filename_and_preserves_path(tmp_path, temporary_settings, monkeypatch):
    from backend import library_subtitles
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    _, episode_id, _, video_path = seed_playable_episode(db_path, media_root)
    monkeypatch.setattr(library_subtitles, "_http_download", lambda *_args, **_kwargs: b"1\n00:00:01,000 --> 00:00:02,000\nTest")
    response = client.post(f"/library/episodes/{episode_id}/subtitles/select", json={
        "source": "jimaku", "entryId": 7, "filename": "Release 01.srt",
        "downloadUrl": "https://jimaku.cc/entry/7/download/subtitle.srt",
    })
    assert response.status_code == 200
    data = response.get_json()
    subtitle_path = video_path.with_suffix(".srt")
    assert data == {
        "ok": True,
        "found": True,
        "subtitleFileId": data["subtitleFileId"],
        "subtitleFilename": subtitle_path.name,
        "subtitlePath": str(subtitle_path),
        "subtitleUrl": f"/library/file/{data['subtitleFileId']}",
    }
    assert subtitle_path.exists()


def test_library_series_endpoint_returns_normalized_ok_payload(tmp_path, temporary_settings):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    seed_playable_episode(db_path, media_root)

    response = client.get("/library/series")
    data = response.get_json()

    assert response.status_code == 200
    assert data["series"][0]["title"] == "Show"
    assert data["series"][0]["linkStatus"] == "partial"


def test_library_episode_playback_returns_urls_for_existing_video(tmp_path, temporary_settings):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    _, episode_id, file_id, _ = seed_playable_episode(db_path, media_root)

    response = client.get(f"/library/episodes/{episode_id}/playback")
    data = response.get_json()

    assert response.status_code == 200
    assert data["episodeId"] == episode_id
    assert data["videoFileId"] == file_id
    assert data["videoUrl"] == f"/library/file/{file_id}"
    assert data["subtitleUrl"] is None


def test_library_episode_playback_404_for_unknown_episode(tmp_path, temporary_settings):
    client, *_ = make_client(tmp_path, temporary_settings)

    response = client.get("/library/episodes/999/playback")

    assert response.status_code == 404
    assert response.get_json()["error"] == "Episode not found"


def test_player_links_resolve_by_series_and_episode_number(tmp_path, temporary_settings):
    from backend.library_scanner import scan_library

    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    for folder, filenames in {
        "Show": ["Show - 11.mkv", "Show S02E11.mkv", "Bonus.mkv"],
        "Other": ["Other - 11.mkv"],
    }.items():
        series_dir = media_root / folder
        series_dir.mkdir()
        for filename in filenames:
            (series_dir / filename).write_bytes(b"video")
    scan_library(db_path, media_root, {".mkv"}, {".srt"})

    series = {item["title"]: item["id"] for item in client.get("/library/series").get_json()["series"]}
    show_id = series["Show"]
    expected_links = {
        "Show - 11.mkv": f"/player?serialID={show_id}&episodeId=11",
        "Show S02E11.mkv": f"/player?serialID={show_id}&episodeId=11&season=2",
        "Bonus.mkv": f"/player?serialID={show_id}&episodeId=key%3Ashow%7Cunknown%7Cbonus",
    }

    for title, series_id in series.items():
        episodes = client.get(f"/library/series/{series_id}").get_json()["episodes"]
        if title == "Show":
            assert {Path(episode["videoFilename"]).name: episode["playerUrl"] for episode in episodes} == expected_links
        for episode in episodes:
            query = urlsplit(episode["playerUrl"]).query
            response = client.get(f"/library/series/{series_id}/playback?{query}")
            assert response.status_code == 200
            playback = response.get_json()
            assert playback["episodeId"] == episode["id"]
            assert playback["videoFileId"] == episode["videoFileId"]
            assert playback["playerUrl"] == episode["playerUrl"]

    other_id = series["Other"]
    assert client.get(f"/library/series/{other_id}/playback?episodeId=11&season=2").status_code == 404
    assert client.get(f"/library/series/{other_id}/playback?episodeId=key%3Ashow%7Cunknown%7Cbonus").status_code == 404


def test_delete_missing_library_episode_removes_db_entry_and_preserves_card(tmp_path, temporary_settings):
    client, db_path, _ = make_client(tmp_path, temporary_settings)
    with get_db(db_path) as conn:
        series_id = conn.execute(
            "INSERT INTO series(title, normalized_title) VALUES(?, ?)",
            ("Show", "show"),
        ).lastrowid
        episode_id = conn.execute(
            "INSERT INTO episodes(series_id, normalized_key, title) VALUES(?, ?, ?)",
            (series_id, "show|unknown", "Episode Unknown"),
        ).lastrowid
        conn.execute(
            "INSERT INTO watch_progress(episode_id, completed) VALUES(?, 1)",
            (episode_id,),
        )
        conn.execute(
            "INSERT INTO cards(series_id, episode_id, note_id) VALUES(?, ?, ?)",
            (series_id, episode_id, "note-1"),
        )

    response = client.delete(f"/library/episodes/{episode_id}")

    assert response.status_code == 200
    assert response.get_json()["episodeId"] == episode_id
    with get_db(db_path) as conn:
        assert conn.execute("SELECT 1 FROM episodes WHERE id = ?", (episode_id,)).fetchone() is None
        assert conn.execute("SELECT 1 FROM watch_progress WHERE episode_id = ?", (episode_id,)).fetchone() is None
        card = conn.execute("SELECT series_id, episode_id FROM cards WHERE note_id = 'note-1'").fetchone()
        assert card["series_id"] == series_id
        assert card["episode_id"] is None


def test_delete_library_episode_rejects_episode_with_existing_media(tmp_path, temporary_settings):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    _, episode_id, _, _ = seed_playable_episode(db_path, media_root)

    response = client.delete(f"/library/episodes/{episode_id}")

    assert response.status_code == 409
    assert response.get_json()["error"] == "Episode still has existing media files"
    with get_db(db_path) as conn:
        assert conn.execute("SELECT 1 FROM episodes WHERE id = ?", (episode_id,)).fetchone() is not None


def test_serve_library_file_rejects_paths_outside_media_root(tmp_path, temporary_settings):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    outside_file = tmp_path / "outside.mkv"
    outside_file.write_bytes(b"video")

    with get_db(db_path) as conn:
        series_id = conn.execute(
            "INSERT INTO series(title, normalized_title) VALUES(?, ?)",
            ("Show", "show"),
        ).lastrowid
        episode_id = conn.execute(
            "INSERT INTO episodes(series_id, normalized_key) VALUES(?, ?)",
            (series_id, "show|s1|e1"),
        ).lastrowid
        file_id = conn.execute(
            """
            INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists, is_primary)
            VALUES(?, ?, 'video', ?, ?, 1, 1)
            """,
            (series_id, episode_id, str(outside_file), "outside.mkv"),
        ).lastrowid

    response = client.get(f"/library/file/{file_id}")

    assert response.status_code == 403
    assert response.get_json()["error"] == "File is outside MEDIA_LIBRARY_DIR"


def test_serve_library_ass_file_preserves_original_source(tmp_path, temporary_settings):
    client, db_path, media_root = make_client(tmp_path, temporary_settings)
    series_id, episode_id, _, _ = seed_playable_episode(db_path, media_root)
    source = "[Events]\nDialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{3\\pos(960,12)}字幕\n"
    subtitle_path = media_root / "Show" / "Show - 01.ass"
    subtitle_path.write_text(source, encoding="utf-8")

    with get_db(db_path) as conn:
        file_id = conn.execute(
            """
            INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists, is_primary)
            VALUES(?, ?, 'subtitle', ?, ?, 1, 1)
            """,
            (series_id, episode_id, str(subtitle_path), str(subtitle_path.relative_to(media_root))),
        ).lastrowid

    response = client.get(f"/library/file/{file_id}")

    assert response.status_code == 200
    assert response.data == subtitle_path.read_bytes()


def test_library_scan_path_rejects_directory_outside_media_root(tmp_path, temporary_settings):
    client, *_ = make_client(tmp_path, temporary_settings)
    outside_dir = tmp_path / "outside-dir"
    outside_dir.mkdir()

    response = client.post("/library/scan-path", json={"path": str(outside_dir)})

    assert response.status_code == 403
    assert response.get_json()["error"] == "Path must be inside MEDIA_LIBRARY_DIR"


def test_scan_requires_post(tmp_path, temporary_settings, monkeypatch):
    client, _, _ = make_client(tmp_path, temporary_settings)
    calls = []
    monkeypatch.setattr(file_routes, 'start_job', lambda *args: calls.append(args) or {'id': 'test'})
    assert client.get('/library/scan').status_code == 405
    assert calls == []
    assert client.post('/library/scan').status_code == 202
    assert len(calls) == 1


def test_relink_rejects_existing_path_outside_root(tmp_path, temporary_settings, monkeypatch):
    client, _, _ = make_client(tmp_path, temporary_settings)
    monkeypatch.setattr(series_routes, 'relink_library_series_files', lambda **_: pytest.fail('Must not scan'))
    assert client.post('/library/series/1/relink', json={'path': str(tmp_path)}).status_code == 400


def test_file_read_keeps_database_unchanged(tmp_path, temporary_settings):
    from backend.repositories.playback_repository import get_library_file_by_id
    client, db, root = make_client(tmp_path, temporary_settings)
    seed_playable_episode(db, root)
    with get_db(db) as conn:
        row = conn.execute("SELECT * FROM library_files WHERE file_type = 'video'").fetchone()
        before = dict(row)
    from pathlib import Path
    Path(before['path']).unlink()
    assert get_library_file_by_id(db, before['id'])['found']
    with get_db(db) as conn:
        assert dict(conn.execute('SELECT * FROM library_files WHERE id = ?', (before['id'],)).fetchone()) == before
    assert client.post('/library/refresh-files').json['markedMissing'] == 1
