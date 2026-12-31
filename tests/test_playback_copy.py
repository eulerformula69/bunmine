"""Check actual encoded packets and original time positions, not command strings."""

import json
import os
import shutil
import subprocess

import pytest

from backend.services import playback_copy
from backend.services.fragment_service import resolve_fragment
from backend.services.media_export_service import create_audio_clip, create_screenshot
from test_library_routes import make_client, seed_playable_episode


def packets(path, stream):
    result = subprocess.run(
        [
            "ffprobe", "-v", "error", "-select_streams", stream, "-show_packets",
            "-show_data_hash", "sha256", "-show_entries", "packet=pts_time,data_hash", "-of", "json", str(path),
        ],
        capture_output=True, check=True,
    )
    return json.loads(result.stdout)["packets"]


@pytest.mark.skipif(not shutil.which("ffmpeg") or not shutil.which("ffprobe"), reason="Needs FFmpeg and ffprobe")
def test_on_demand_copy(tmp_path, temporary_settings, monkeypatch):
    client, db, root = make_client(tmp_path, temporary_settings)
    _, _, file_id, original = seed_playable_episode(db, root)
    subprocess.run(
        [
            "ffmpeg", "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:d=4",
            "-f", "lavfi", "-i", "sine=d=4", "-f", "lavfi", "-i", "sine=d=4:f=880",
            "-map", "0", "-map", "1", "-map", "2", "-c:v", "libx264", "-c:a", "aac",
            "-metadata:s:a:0", "language=eng", "-metadata:s:a:1", "language=jpn", str(original),
        ], check=True,
    )
    before = original.read_bytes(), original.stat().st_mtime_ns
    api = f"/library/file/{file_id}"
    info = client.get(api + "/streams").json
    cache = temporary_settings.data_dir / "playback-cache"
    assert not cache.exists()
    assert [t["language"] for t in info["tracks"]] == ["eng", "jpn"]
    payload = {"sourceVersion": info["sourceVersion"], "trackIndex": "2"}
    assert client.post(api + "/remux", json={**payload, "trackIndex": "0"}).status_code == 422
    with monkeypatch.context() as patch:
        patch.setattr(playback_copy, "MAX_BYTES", 1)
        assert client.post(api + "/remux", json=payload).status_code == 422
    cache.mkdir(exist_ok=True, parents=True)
    (cache / ("1-" + "0" * 64 + ".part.mp4")).write_bytes(b"partial")
    url = client.post(api + "/remux", json=payload).json["url"]
    assert client.post(api + "/remux", json=payload).json["url"] == url
    assert len(list(cache.iterdir())) == 1
    assert client.get(url, environ_overrides={"REMOTE_ADDR": "192.168.1.1"}).status_code == 404
    output = next(cache.iterdir())
    for stream, copied in [("v:0", "v:0"), ("a:1", "a:0")]:
        source_packets, copy_packets = packets(original, stream), packets(output, copied)
        assert len(source_packets) == len(copy_packets)
        for a, b in zip(source_packets, copy_packets, strict=True):
            assert a["data_hash"] == b["data_hash"]
            assert abs(float(a["pts_time"]) - float(b["pts_time"])) < 0.003

    other = {**payload, "trackIndex": "1"}
    assert client.post(api + "/remux", json=other).json["url"] != url
    for request in [payload, other]:
        path, clip = resolve_fragment(
            {**request, "videoFileId": file_id, "start": 0, "end": 1}, client.application.config["SETTINGS"],
        )
        assert path == original and clip["trackIndex"] == request["trackIndex"]
    for target, path in [(api, original), (url, output)]:
        with client.get(target, headers={"Range": "bytes=1024-1055"}) as response:
            assert response.status_code == 206 and response.data == path.read_bytes()[1024:1056]
        assert client.get(target, headers={"Range": f"bytes={path.stat().st_size}-"}).status_code == 416
    assert before == (original.read_bytes(), original.stat().st_mtime_ns)
    os.utime(original, (1, 1))
    for export in (create_audio_clip, create_screenshot):
        with pytest.raises(ValueError, match="Видео изменилось"):
            export(client.application.config["SETTINGS"], {**payload, "videoFileId": file_id, "time": 0,
                                                          "start": 0, "end": 1})
    assert client.get(url).status_code == 404
    assert client.post(api + "/remux", json=payload).status_code == 422
    os.utime(output, (1, 1))
    client.get(api + "/streams")
    assert not output.exists()
