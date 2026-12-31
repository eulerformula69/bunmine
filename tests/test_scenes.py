from backend.app import create_app
from backend.repositories.connection import get_db
from backend.repositories.library_repository import init_library_db


def test_scene_round_trip(temporary_settings, monkeypatch):
    s = temporary_settings
    s.data_dir.mkdir()
    s.media_library_dir.mkdir()
    path = s.media_library_dir / "scene.mp4"
    path.write_bytes(b"fixture")
    init_library_db(s.library_db_path)
    with get_db(s.library_db_path) as db:
        db.execute("INSERT INTO series(title, normalized_title, sort_title) VALUES ('A','a','A')")
        db.execute("INSERT INTO episodes(series_id, episode_number, title, normalized_key) VALUES (1,1,'A','a')")
        db.execute("""INSERT INTO library_files(series_id,episode_id,file_type,path,relative_path,is_primary,file_exists)
                      VALUES(1,1,'video',?,'scene.mp4',1,1)""", (str(path),))
    monkeypatch.setattr("backend.services.fragment_service.audio_tracks", lambda *args: (
        [{"index": "2", "language": "jpn", "position": 1}], 2))
    app = create_app(s, initialize=False)
    phone, pc = app.test_client(), app.test_client()
    route = "/api/scenes"
    data = dict(id="a"*32, videoFileId=1, startMs=500, endMs=4000, trackIndex="2",
                sourceVersion=f"7:{path.stat().st_mtime_ns}")
    assert phone.post(route, json=data).status_code == 201
    assert phone.post(route, json=data).status_code == 200
    assert phone.post(route, json=dict(data, startMs=600)).status_code == 409
    items = pc.get(route).json["items"]
    assert items == [{**data, "text": "", "episodeId": 1, "label": "scene.mp4", "done": 0}]
    for _ in range(2):
        assert pc.put(route + "/" + data["id"], json={"done": True}).status_code == 200
    assert phone.get(route).json["items"][0]["done"]
    assert phone.post(route, json=dict(data, id="b"*32, trackIndex="3")).status_code == 409
    path.write_bytes(b"replacement")
    assert phone.post(route, json=dict(data, id="c"*32)).status_code == 409
    assert phone.post(route, json=data).status_code == 200
    with get_db(s.library_db_path) as db:
        assert db.execute("SELECT COUNT(*) FROM mining_candidates").fetchone()[0] == 0
