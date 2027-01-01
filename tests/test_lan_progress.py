import pytest

from backend.app import create_app
from backend.repositories.connection import get_db
from backend.repositories.library_repository import init_library_db


@pytest.fixture
def client(temporary_settings):
    init_library_db(temporary_settings.library_db_path)
    root = temporary_settings.media_library_dir
    root.mkdir()
    video = root / "show.mp4"
    video.write_bytes(b"0123456789")
    outside = root.parent / "private.mp4"
    outside.write_bytes(b"private")
    with get_db(temporary_settings.library_db_path) as db:
        db.execute("INSERT INTO series(title, normalized_title) VALUES ('Show', 'show')")
        db.execute("INSERT INTO episodes(series_id, normalized_key, episode_number) VALUES(1, 'show|1', 1)")
        for path in (video, outside):
            db.execute("""INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists)
                          VALUES(1, 1, 'video', ?, ?, 1)""", (str(path), path.name))
    return create_app(temporary_settings, initialize=False).test_client()


LAN = {"REMOTE_ADDR": "192.168.10.2"}


def test_phone_resume_beacon_retry_and_backward_seek(client):
    episode = "/library/episodes/1"
    pc = client.get(episode + "/playback").json

    def send(player, sequence, position, watched, remote=None):
        return client.post(episode + "/progress", environ_overrides=remote, json={
            "currentTimeSeconds": position, "durationSeconds": 1440, "progressEpoch": player["progressEpoch"],
            "sequence": sequence, "sessionWatchedSeconds": watched,
        })

    assert send(pc, 1, 120, 12).json["progress"]["watched_seconds"] == 12
    phone = client.get("/library/series/1/playback?episodeId=1", environ_overrides=LAN).json
    assert phone["currentTimeSeconds"] == 120
    for _ in range(2):
        assert send(phone, 2, 180, 60, LAN).json["progress"]["watched_seconds"] == 72
        assert send(pc, 2, 125, 17).status_code == 409
        assert send(phone, 1, 150, 30, LAN).json["progress"]["current_time_seconds"] == 180
    assert client.post(episode + "/progress", json={"currentTimeSeconds": 5}).status_code == 409
    assert client.get(episode + "/playback").json["currentTimeSeconds"] == 180
    assert send(phone, 3, 125, 60, LAN).json["progress"]["watched_seconds"] == 72
    assert client.get(episode + "/playback").json["currentTimeSeconds"] == 125
    assert send(phone, -1, 90, 60, LAN).status_code == 400
    assert send(phone, 4, 90, "NaN", LAN).status_code == 400


def test_manual_reset_survives_progress_retry_and_page_hide(client):
    episode = "/library/episodes/1"
    epoch = client.get(episode + "/playback").json["progressEpoch"]
    payload = {
        "progressEpoch": epoch, "sequence": 1, "currentTimeSeconds": 120,
        "sessionWatchedSeconds": 90, "completed": True,
    }

    def save(**changes):
        response = client.post(episode + "/progress", json={**payload, **changes})
        assert response.status_code == 200
        return response.json["progress"]

    assert save()["completed"] == 1
    assert client.post(episode + "/completed", json={"completed": False}).status_code == 200
    assert save()["completed"] == 0
    for sequence in (2, 3):
        result = save(sequence=sequence, completed=False)
        assert result["completed"] == 0
        assert result["watched_seconds"] == 90
    assert save(sequence=4)["completed"] == 1


def test_private_library_access(client):
    assert client.get("/library/series", environ_overrides=LAN).json["series"][0]["title"] == "Show"
    with client.get("/library/file/1", headers={"Range": "bytes=3-5"}, environ_overrides=LAN) as response:
        assert response.status_code == 206 and response.data == b"345"
    assert client.get("/library/file/2", environ_overrides=LAN).status_code == 403
    assert client.get("/api/scenes", environ_overrides=LAN).status_code == 200
    assert client.get("/api/scenes", environ_overrides={"REMOTE_ADDR": "8.8.8.8"}).status_code == 403
    assert client.get("/library/series", headers={"Origin": "https://example.org"}).status_code == 403
    assert client.get("/library/db/status", base_url="http://bunmine.test").status_code == 403
    assert client.get("/library/db/status").status_code == 200
    assert client.patch("/player-settings", json={"ankiUrl": "private", "language": "ru"}).status_code == 200
    assert client.get("/player-settings", environ_overrides=LAN).json["settings"] == {"language": "ru"}


@pytest.mark.parametrize("method,path", [
    ("GET", "/library/db/status"), ("POST", "/library/scan-path"), ("DELETE", "/library/series/1"),
    ("POST", "/audio-to-anki"), ("POST", "/screenshot"), ("POST", "/asr-fragment"),
    ("POST", "/known-anki-words/refresh"), ("PATCH", "/player-settings"), ("GET", "/mining-candidates"),
])
def test_lan_cannot_use_desktop_routes(client, method, path):
    response = client.open(path, method=method, json={"filename": "uploaded.mp4"}, environ_overrides=LAN,
                           headers={"X-Forwarded-For": "127.0.0.1"})
    assert response.status_code == 403
