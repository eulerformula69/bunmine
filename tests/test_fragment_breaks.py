from types import SimpleNamespace
from unittest.mock import Mock

import numpy as np
import pytest
from flask import Flask

from backend.routes.media_routes import media_bp
from backend.services import fragment_breaks as fb
from backend.services import fragment_service as fs
from backend.services import fragment_speech as speech


def seg(text, start, end):
    return SimpleNamespace(text=text, start=start, end=end)


def activity(speech_frames=3, pause_frames=16):
    return [1] * speech_frames + [0] * pause_frames + [1] * speech_frames


def test_pause_duration_and_supported_islands():
    assert fb.pause_intervals(activity()) == [(96, 608)]
    assert fb.pause_intervals(activity(pause_frames=15)) == []
    assert fb.pause_intervals(activity(speech_frames=2)) == []
    assert fb.pause_intervals([0] * 16 + [1] * 4 + [0] * 16) == []
    # Short holes inside speech are bridged, and transient noise in the pause is ignored.
    flags = [1] * 2 + [0] * 2 + [1] * 2 + [0] * 10 + [1] + [0] * 10 + [1] * 3
    assert fb.pause_intervals(flags) == [(192, 864)]


def test_original_codepoints_after_strip_and_sudachi():
    segments = [seg(" 今日は晴れ", 0.02, .35), seg("明日は雨  ", .35, .9)]
    assert fb.phrase_offsets(segments, "今日は晴れ明日は雨", activity()) == [5]
    segments = [seg(" \U0002098e", 0, .35), seg("あなた  ", .35, .9)]
    assert fb.phrase_offsets(segments, "\U0002098eあなた", activity()) == [1]
    # The character between the segments is a part of a larger lexical unit.
    segments = [seg("東京", 0, .35), seg("都出身", .35, .9)]
    assert fb.phrase_offsets(segments, "東京都出身", activity()) == []
    segments = [seg("今日は晴れ。", 0, .35), seg("明日は雨", .35, .9)]
    assert fb.phrase_offsets(segments, "今日は晴れ。明日は雨", activity()) == [6]


@pytest.mark.parametrize("left,right",[
    ("今日は晴れ ", "明日は雨"),
    ("今日は晴れ", "\u3000明日は雨"),
    ("今日は晴れ", "。明日は雨"),
    ("今日は晴れ「", "明日は雨"),
    ("今日は晴れ", "\u3099明日は雨"),
    ("今日は晴れ\ufe0f", "明日は雨"),
    ("今日は晴れ\u200d", "明日は雨"),
    ("今日は晴れ🙂", "明日は雨"),
    ("明日\u1100", "\u1161雨"),
])
def test_dont_break_whitespace_punctuation_or_grapheme(left, right, monkeypatch):
    monkeypatch.setattr(fb, "_lexical_ends", lambda x: set(range(len(x))))
    segments = [seg(left, 0, .35), seg(right, .35, .9)]
    assert fb.phrase_offsets(segments, left + right, activity()) == []


def test_ambiguous_nearest_time_and_outside_window(monkeypatch):
    monkeypatch.setattr(fb, "_lexical_ends", lambda _x: {1, 2, 3})
    assert fb.phrase_offsets([seg("雨", 0, .32),seg("雪", .32, .384),seg("風", .384, .9)],
                             "雨雪風", activity()) == []
    assert fb.phrase_offsets([seg("雨", 0, .0),seg("雪", .0, .9)],
                             "雨雪", [1] * 16 + [0] * 16 + [1] * 3) == []
    assert fb.phrase_offsets([seg("雨", 0, .352),seg("雪", .352, .5),seg("風", .5, .9)],
                             "雨雪風", activity()) == [1]


def test_deduplicate_and_sort_offsets(monkeypatch):
    monkeypatch.setattr(fb, "_lexical_ends", lambda _x: {1, 2, 3})
    flags = activity() + [0] * 16 + [1] * 3
    # The one boundary is within +/-200 ms of BOTH pauses, but output is set-valued.
    assert fb.phrase_offsets([seg("雨", 0, .656), seg("雪", .656, 1.4)], "雨雪", flags) == [1]
    assert fb.phrase_offsets([seg("雨", 0, .352),seg("雪", .352, .96),seg("風", .96, 1.4)],
                             "雨雪風", flags) == [1, 2]


def test_empty_mismatched_and_bad_timestamps():
    assert fb.phrase_offsets([], "", []) == []
    assert fb.phrase_offsets([seg("雨雪", 0, .352)], "雨雪", activity()) == []
    assert fb.phrase_offsets([seg("雨", 0, .352),seg("雪", .352, .9)], "別", activity()) == []
    assert fb.phrase_offsets([seg("雨", 0, float("nan")),seg("雪", .352, .9)], "雨雪", activity()) == []
    assert fb.phrase_offsets([seg("雨", 0, .352),seg("", .352, .4),seg("雪", .4, .9)],
                             "雨雪", activity()) == []


def test_optional_vad_and_dictionary_fail_open(monkeypatch):
    segments = [seg("今日は晴れ", 0, .352),seg("明日は雨", .352, .9)]
    raw = "今日は晴れ明日は雨"
    pcm = b"\x00\x01" * 16000
    detector = Mock(side_effect=RuntimeError("optional detector failed"))
    monkeypatch.setattr(speech, "model_path", lambda: None)
    monkeypatch.setattr(speech, "_session", Mock(return_value=object()))
    monkeypatch.setattr(speech, "activity_frames", detector)
    assert fb.optional_phrase_offsets(segments, raw, pcm) == []
    detector.assert_not_called()
    monkeypatch.setattr(speech, "model_path", lambda: "available")
    assert fb.optional_phrase_offsets(segments, raw, pcm) == []
    detector.assert_called_once()
    monkeypatch.setattr(speech, "activity_frames", lambda *_args: activity())
    monkeypatch.setattr(fb, "_lexical_ends", Mock(side_effect=RuntimeError("optional dictionary failed")))
    assert fb.optional_phrase_offsets(segments, raw, pcm) == []


def test_fragment_api_metadata_only_on_success_and_no_second_decode(temporary_settings, monkeypatch):
    app = Flask(__name__)
    app.config["SETTINGS"] = temporary_settings
    app.register_blueprint(media_bp)
    client = app.test_client()
    pcm = np.full(16000, 1200, dtype="<i2").tobytes()
    extract = Mock(return_value=pcm)
    decode = Mock(return_value=[seg(" \U0002098e", 0, .352),seg("あなた  ", .352, .9)])
    vad = Mock(return_value=activity())
    monkeypatch.setattr(fs, "resolve_fragment", lambda *_: (None, {"start": 112, "end": 113, "trackIndex": "2"}))
    monkeypatch.setattr(fs, "extract", extract)
    monkeypatch.setattr(fs, "_ensure_model", lambda: ("version", "Kotoba Whisper v2.0", decode))
    monkeypatch.setattr(fs, "_renew_idle_timer", lambda: None)
    monkeypatch.setattr(fs, "model_version", lambda: "same-version")
    monkeypatch.setattr(speech, "model_path", lambda: "available")
    monkeypatch.setattr(speech, "_session", lambda *_: None)
    monkeypatch.setattr(speech, "activity_frames", vad)
    # Legacy clients and metadata-only requests unaffected.
    meta = client.post("/asr-fragment", json={}).get_json()
    assert meta["text"] == "" and "breakOffsets" not in meta
    decode.assert_not_called()
    vad.assert_not_called()
    result = client.post("/asr-fragment", json={"recognize": True})
    assert result.status_code == 200 and result.json["text"] == "\U0002098eあなた"
    assert result.json["breakOffsets"] == [1]
    assert result.json["modelVersion"] == "same-version"
    extract.assert_called_once()
    decode.assert_called_once()
    vad.assert_called_once_with(pcm, None)
    # Reazon/raw string uses old text, even when the optional VAD is available.
    decode.return_value = " CPU text "
    assert fs.recognize(pcm) == ("Kotoba Whisper v2.0", "CPU text")
    res = client.post("/asr-fragment", json={"recognize": True}).get_json()
    assert res["text"] == "CPU text" and "breakOffsets" not in res
    vad.assert_called_once()
    # Optional activity failure doesn't downgrade successful ASR.
    decode.return_value = [seg(" \U0002098e", 0, .352),seg("あなた  ", .352, .9)]
    vad.side_effect = RuntimeError("no VAD")
    res = client.post("/asr-fragment", json={"recognize": True}).get_json()
    assert res["text"] == "\U0002098eあなた" and "breakOffsets" not in res
    extract.return_value = b"\x00\x00" * 16000
    res = client.post("/asr-fragment", json={"recognize": True}).get_json()
    assert res["text"] == "" and "breakOffsets" not in res
