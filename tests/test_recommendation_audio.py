import shutil
import struct
import wave
from array import array

import pytest

from backend.app import create_app
from backend.services.recommendation_audio import measure_levels


@pytest.mark.parametrize(("values", "expected"), [
    ([0.0] * 1000, "silent"),
    ([0.01] * 1000, "quiet"),
    ([0.1] * 1000, "normal"),
    ([0.0] * 320 + [0.1] * 320, "pauses"),
    ([1.0] + [0.1] * 999, "clipping"),
    ([1.0] + [0.1] * 1000, "normal"),
])
def test_audio_warnings(values, expected):
    assert measure_levels(struct.pack(f"<{len(values)}f", *values))["level"] == expected


@pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg is required for decoding")
def test_check_decodes_only_the_recommended_interval(temporary_settings, tmp_path, monkeypatch):
    from backend.services import recommendation_capture as capture
    from backend.services import recommendation_audio as audio

    srt = tmp_path / "source.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:02,000\n猫だ。\n", encoding="utf-8")
    files = [{"episodeId": 1, "episode": "1", "trackId": 7, "path": str(srt)}]
    monkeypatch.setattr(capture, "_recommendation_sources", lambda *_: ({}, [1], files))
    monkeypatch.setattr(capture, "get_episode_playback", lambda *_: {"playback": {"seriesId": 2, "videoFileId": 3}})
    source = tmp_path / "source.wav"
    with wave.open(str(source), "wb") as stream:
        stream.setparams((1, 2, 16000, 0, "NONE", ""))
        stream.writeframes(array("h", [0] * 16000 + [4096, -4096] * 8000).tobytes())
    monkeypatch.setattr(audio, "resolve_video_path_from_payload", lambda *_: (source, {}, None))
    rec = dict(id="r1", word="猫", episodeId=1, trackId=7, start=1, end=2, anchorStart=1, anchorEnd=2, sentence="猫だ。")
    client = create_app(temporary_settings, initialize=False).test_client()
    url = "/library/series/2/mining-recommendations/audio"
    assert client.post(url, json={**rec, "trackId": 5}).status_code == 409
    assert client.post(url, json={**rec, "end": 99}).status_code == 409
    result = client.post(url, json=rec)
    assert result.json == dict(ok=True, level="normal", rms=-18.1, peak=-18.1, quietPercent=0)
    assert client.post(url, json=rec).json == result.json
    source.unlink()
    failed = client.post(url, json=rec)
    assert failed.status_code == 409
    assert str(tmp_path) not in failed.get_data(as_text=True)
