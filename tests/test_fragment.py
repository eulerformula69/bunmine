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
        assert "audio" not in result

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


@pytest.mark.parametrize("layout,channels", [("mono", 1), ("stereo", 2), ("5.1", 6)])
def test_fragment_listening_quality(temporary_settings, layout, channels):
    import struct
    import numpy as np

    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("Needs FFmpeg and FFprobe")
    base = temporary_settings.video_dir
    base.mkdir(parents=True)
    t = np.arange(48000) / 48000
    tone = 0.3 * (np.sin(2 * np.pi * 10000 * t) + np.sin(2 * np.pi * 14000 * t))
    original = np.column_stack([tone * (-1) ** i for i in range(channels)]).astype("<f4")
    subprocess.run(
        [
            "ffmpeg",
            "-v",
            "error",
            "-f",
            "f32le",
            "-ar",
            "48000",
            "-channel_layout",
            layout,
            "-i",
            "pipe:0",
            "-c:a",
            "pcm_f32le",
            str(base / "hq.mkv"),
        ],
        input=original.tobytes(),
        check=True,
    )
    app = Flask(__name__)
    app.config["SETTINGS"] = temporary_settings
    app.register_blueprint(media_bp)
    client = app.test_client()
    request = {"filename": "hq.mkv", "start": 0, "end": 1}
    meta = client.post("/asr-fragment", json=request).get_json()
    assert "audio" not in meta
    request.update(trackIndex=meta["trackIndex"], sourceVersion=meta["sourceVersion"])
    for _ in range(2):
        response = client.post("/fragment-audio", json=request)
        assert response.mimetype == "audio/wav"
        wav = response.data
        assert struct.unpack_from("<HI", wav, 22) == (channels, 48000)
        pcm = np.frombuffer(wav, dtype="<f4", offset=wav.index(b"data") + 8)
        np.testing.assert_array_equal(pcm, original.ravel())
    peaks = client.post("/fragment-waveform", json=request).get_json()["peaks"]
    assert len(peaks) == 1200 and min(peaks) > 10_000
    assert client.post("/fragment-waveform", json={**request, "end": 31}).status_code == 400
    request.update(sourceVersion="stale")
    assert client.post("/fragment-audio", json=request).status_code == 400
