import numpy as np
from flask import Flask

from backend.routes.media_routes import media_bp
from backend.services import fragment_audio, fragment_speech


def test_vad_preserves_frame_grid_and_context():
    class Session:
        def run(self, _outputs, inputs):
            frames = inputs["input"]
            assert frames.shape == (3, 576)
            assert not frames[0, :64].any()
            np.testing.assert_array_equal(frames[1:, :64], frames[:-1, -64:])
            assert not frames[-1, 65:].any()  # last (one-sample) frame is right-padded
            assert not inputs["h"].any() and not inputs["c"].any()
            assert frames[0, 64] == 0.5
            return [np.array([.5, .99, .1]), None, None]

    pcm = np.full(1025, 16384, dtype="<i2").tobytes()
    assert fragment_speech.activity_frames(pcm, Session()) == [1, 1, 0]
    assert fragment_speech.activity_frames(b"", Session()) == []


def test_detector_optional_and_no_effect_on_original(temporary_settings, monkeypatch):
    app = Flask(__name__)
    app.config["SETTINGS"] = temporary_settings
    app.register_blueprint(media_bp)
    client = app.test_client()
    monkeypatch.setattr(fragment_speech, "model_path", lambda: None)
    monkeypatch.setattr(fragment_audio, "waveform", lambda _d, _s: [120, 0])
    monkeypatch.setattr(fragment_speech, "resolve_fragment", lambda _d, _s, _max_s: (None, {}))
    for mode in (None, "speech", None):
        payload = {"trackIndex":"1","sourceVersion":"version"}
        if mode:
            payload["mode"] = mode
        r = client.post("/fragment-waveform", json=payload)
        if mode:
            assert r.status_code == 503
        else:
            assert r.status_code == 200 and r.json["peaks"] == [120, 0] and not r.json["speechAvailable"]
    assert client.post("/fragment-waveform", json={"mode":"speech"}).status_code == 400
