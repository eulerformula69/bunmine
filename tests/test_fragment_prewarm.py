import shutil
import sqlite3
import struct
import subprocess
import threading
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import Mock, patch

import pytest
from flask import Flask

from backend.routes.media_routes import media_bp
from backend.services import fragment_prewarm as warm
from backend.services import fragment_service as fs


def client_for(settings):
    app = Flask(__name__)
    app.config["SETTINGS"] = settings
    app.register_blueprint(media_bp)
    return app.test_client()


@pytest.fixture
def isolated_model(monkeypatch):
    monkeypatch.setattr(fs, "_engine", None)
    monkeypatch.setattr(fs, "_idle", None)
    yield
    if fs._idle:
        fs._idle.cancel()


def test_shared_load_manual_gate_and_real_expiry(isolated_model, monkeypatch):
    entered = threading.Event()
    permit_load = threading.Event()
    decoding = threading.Event()
    permit_decode = threading.Event()
    pcm = struct.pack("<16h", *([1000] * 16))

    def load():
        entered.set()
        assert permit_load.wait(5)
        def decode(samples):
            decoding.set()
            assert permit_decode.wait(5)
            return "manual"
        return "same engine", decode

    loader = Mock(side_effect=load)
    monkeypatch.setattr(fs, "load_engine", loader)
    monkeypatch.setattr(fs, "model_version", lambda: "v1")
    # Wait until W has actually entered its manual lane (including a cold NumPy
    # import) before letting the in-flight model load complete.
    manual_entered = threading.Event()
    real_gate = threading.Lock()
    class NotifyingGate:
        def acquire(self, **kwargs):
            acquired = real_gate.acquire(**kwargs)
            if acquired:
                manual_entered.set()
            return acquired
        def release(self):
            real_gate.release()
    monkeypatch.setattr(fs, "_recognition_gate", NotifyingGate())
    with ThreadPoolExecutor(max_workers=3) as pool:
        a = pool.submit(fs.warm_model)
        assert entered.wait(5)
        first_w = pool.submit(fs.recognize, pcm)
        other_tab = pool.submit(fs.warm_model)
        assert manual_entered.wait(5)
        permit_load.set()
        assert decoding.wait(5), "W must await the existing load, not return busy"
        try:
            with pytest.raises(fs.RecognitionBusy):
                fs.recognize(pcm)
        finally:
            permit_decode.set()
        assert first_w.result(5) == ("same engine", "manual")
        a.result(5)
        other_tab.result(5)
    assert loader.call_count == 1
    monkeypatch.setattr(fs, "IDLE_SECONDS", .15)
    fs.warm_model()
    fs._idle.join(5)
    assert fs._engine is None, "no retained/parked model after the last lease"
    fs.warm_model()
    assert loader.call_count == 2


def test_new_version_reload_and_manual_retry(isolated_model, monkeypatch):
    loader = Mock(side_effect=[RuntimeError("unavailable"), ("test", lambda x: "same"), ("new", lambda x: "new")])
    monkeypatch.setattr(fs, "load_engine", loader)
    monkeypatch.setattr(fs, "model_version", lambda: "v1")
    with pytest.raises(RuntimeError):
        fs.warm_model()
    assert fs._engine is None
    assert fs.recognize(struct.pack("<h", 1234)) == ("test", "same")
    fs.warm_model()
    assert loader.call_count == 2
    monkeypatch.setattr(fs, "model_version", lambda: "v2")
    fs.warm_model()
    assert loader.call_count == 3 and fs._engine[0] == "v2"


def test_file_guard_real_streams_sidecars_and_source_identity(temporary_settings):
    if not shutil.which("ffmpeg") or not shutil.which("ffprobe"):
        pytest.skip("needs FFmpeg and FFprobe")
    base = temporary_settings.video_dir
    base.mkdir(parents=True)
    no_sub = base / "plain.mkv"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "anullsrc", "-t", "1", str(no_sub)], check=True)
    cue = base / "fixture.srt"
    cue.write_text("1\n00:00:00,000 --> 00:00:01,000\nTest\n")
    embedded = base / "embedded.mkv"
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(no_sub), "-i", str(cue), "-map", "0:a", "-map", "1:s",
                    "-c", "copy", str(embedded)], check=True)
    client = client_for(temporary_settings)
    def post(**fields):
        return client.post("/asr-prewarm", json=fields)
    with patch.object(warm, "warm_model") as load, patch.object(fs, "extract", side_effect=AssertionError):
        assert post(filename=embedded.name).json["ready"] is False
        assert post(filename="../no.mkv").status_code == 400
        assert post(filename="missing.mkv").status_code == 400
        assert post(filename=no_sub.name, sourceVersion="obsolete").status_code == 400
        load.assert_not_called()
        info = post(filename=no_sub.name).json
        assert info["ready"] and info["sourceVersion"]
        load.assert_called_once()
        no_sub.with_suffix(".ass").touch()
        assert post(filename=no_sub.name, sourceVersion=info["sourceVersion"]).json["ready"] is False
        assert load.call_count == 1, "new sidecars override the cached stream probe"
        bad = base / "unreadable.mkv"
        bad.write_bytes(b"not media")
        assert post(filename=bad.name).status_code == 503
        assert load.call_count == 1


def test_linked_episode_bitmap_even_when_not_primary(temporary_settings):
    root, db = temporary_settings.media_library_dir, temporary_settings.library_db_path
    root.mkdir()
    db.parent.mkdir()
    path = root / "episode.mkv"
    path.touch()
    with sqlite3.connect(db) as conn:
        conn.execute("CREATE TABLE library_files (id, series_id, episode_id, file_type, path, relative_path, file_exists, is_primary)")
        conn.execute("INSERT INTO library_files VALUES (1,1,7,'video',?,'video',1,1)", (str(path),))
        conn.execute("INSERT INTO library_files VALUES (2,1,7,'subtitle','other-name.idx','sub',1,0)")
    conn.close()
    with patch.object(warm, "_embedded_subtitle", side_effect=AssertionError), patch.object(warm, "warm_model") as load:
        assert client_for(temporary_settings).post("/asr-prewarm", json=dict(videoFileId=1)).json["ready"] is False
        load.assert_not_called()
