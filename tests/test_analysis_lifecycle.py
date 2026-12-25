from threading import Event
from time import monotonic, sleep

from backend.app import create_app
from backend.repositories.connection import get_db
from backend.repositories.library_repository import init_library_db
from backend.services import subtitle_analysis, vocabulary_context, vocabulary_report_service


def test_cache_parses_hashed_bytes_even_if_the_file_changes(temporary_settings, tmp_path, monkeypatch):
    path = tmp_path / "episode.srt"
    original = "1\n00:00:01,000 --> 00:00:02,000\n猫\n".encode()
    replacement = original.replace("猫".encode(), "犬".encode())
    path.write_bytes(original)
    files = [{"episodeId": 1, "episode": "One", "path": str(path)}]
    read = type(path).read_bytes

    def replace_after_read(file):
        data = read(file)
        if file == path:
            path.write_bytes(replacement)
        return data

    with monkeypatch.context() as patch:
        patch.setattr(type(path), "read_bytes", replace_after_read)
        assert next(subtitle_analysis.cached_cues(temporary_settings, files))["sentence"] == "猫"
    assert next(subtitle_analysis.cached_cues(temporary_settings, files))["sentence"] == "犬"
    path.write_bytes(original)
    assert next(subtitle_analysis.cached_cues(temporary_settings, files))["sentence"] == "猫"


def test_repeated_analysis_during_vocabulary_change(temporary_settings, tmp_path, monkeypatch):
    init_library_db(temporary_settings.library_db_path)
    with get_db(temporary_settings.library_db_path) as db:
        db.execute("INSERT INTO series(title, normalized_title) VALUES ('Show', 'show')")
    path = tmp_path / "episode.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:02,000\n猫\n", encoding="utf-8")
    files = [{"episodeId": 1, "episode": "One", "path": str(path)}]
    monkeypatch.setattr(vocabulary_report_service, "_coverage_sources", lambda *_: ({"title": "Show"}, [1], files))
    status = "new"
    monkeypatch.setattr(vocabulary_context, "read_analysis_snapshot", lambda *_: {"words": {"猫": {"status": status}}})
    entered, release = Event(), Event()
    original = vocabulary_context.cached_cues

    def paused(*args):
        if not entered.is_set():
            entered.set()
            assert release.wait(10)
        yield from original(*args)

    monkeypatch.setattr(vocabulary_context, "cached_cues", paused)
    client = create_app(temporary_settings, initialize=False).test_client()

    def start():
        return client.post("/library/series/1/vocabulary-coverage").json["job"]["id"]

    def finish(job_id):
        deadline = monotonic() + 15
        while monotonic() < deadline:
            job = client.get(f"/library/jobs/{job_id}").json["job"]
            if job["status"] in {"completed", "failed"}:
                return job
            sleep(0.02)
        raise AssertionError("Analysis did not finish")

    try:
        first = start()
        assert entered.wait(10)
        assert start() == first
        status = "mature"
        second = start()
        assert second != first
    finally:
        release.set()
    assert finish(first)["status"] == "failed"
    result = finish(second)["result"]
    assert result["total"]["known"] == 1
    assert len(result["history"]) == 1
    assert finish(start())["result"]["history"] == result["history"]
