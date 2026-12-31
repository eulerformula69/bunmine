import shutil
import subprocess

import pytest
from flask import Flask

from backend.routes.media_routes import media_bp


def test_fragment_bounds_and_silence(temporary_settings):
    app = Flask(__name__)
    app.config["SETTINGS"] = temporary_settings
    app.register_blueprint(media_bp)
    client = app.test_client()
    data = {"filename": "test.mkv", "start": 0, "end": 1, "recognize": True, "requestId": 10}
    for end in (None, -1, 0, 17, True):
        assert client.post("/asr-fragment", json={**data, "end": end}).status_code == 400
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("Needs FFmpeg and FFprobe")
    temporary_settings.video_dir.mkdir(parents=True)
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "anullsrc",
            "-map",
            "0",
            "-map",
            "0",
            "-metadata:s:a:1",
            "language=jpn",
            "-t",
            "2",
            str(temporary_settings.video_dir / "test.mkv"),
        ],
        check=True,
    )
    for _ in range(2):
        result = client.post("/asr-fragment", json=data).get_json()
        assert result["trackIndex"] == "1"
        assert result["requestId"] == 10
        assert result["text"] == ""
        assert result["audio"].startswith("UklG")

    conflict = client.post("/asr-fragment", json={**data, "playingTrack": 0, "trackIndex": "99"})
    assert conflict.status_code == 400
    uncertain = client.post("/asr-fragment", json={**data, "playingTrack": 0}).get_json()
    assert uncertain["chooseTrack"] and "audio" not in uncertain
    second = temporary_settings.video_dir / "dual.mkv"
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-i",
            str(second.with_name("test.mkv")),
            "-map",
            "0",
            "-c",
            "copy",
            "-metadata:s:a:0",
            "language=jpn",
            str(second),
        ],
        check=True,
    )
    data["filename"] = second.name
    choice = client.post("/asr-fragment", json=data).get_json()
    assert choice["chooseTrack"] and "audio" not in choice
    assert client.post("/asr-fragment", json={**data, "playingTrack": 1}).get_json()["trackIndex"] == "1"
    assert client.post("/asr-fragment", json={**data, "trackIndex": "0"}).get_json()["trackIndex"] == "0"
