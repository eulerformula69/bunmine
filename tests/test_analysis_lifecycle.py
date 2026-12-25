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


def test_release_only_stops_the_last_analysis_subscriber(temporary_settings):
    from concurrent.futures import ThreadPoolExecutor
    from backend.services import job_service as jobs

    client = create_app(temporary_settings, initialize=False).test_client()
    entered, resume, published = Event(), Event(), Event()

    def worker():
        entered.set()
        assert resume.wait(10)
        jobs.check_cancelled()
        published.set()
        return {"ok": True}

    def release(job):
        url = f"/library/jobs/{job['id']}/subscriptions/{job['subscription']}"
        assert client.delete(url).status_code == 204

    from unittest.mock import patch
    with ThreadPoolExecutor(max_workers=1) as pool, patch.object(jobs, "_executor", pool):
        first = jobs.start_job("vocabulary-coverage", worker, dedupe_key="shared")
        try:
            assert entered.wait(10)
            other = jobs.start_job("vocabulary-coverage", worker, dedupe_key="shared")
            assert first["id"] == other["id"]
            assert first["subscription"] != other["subscription"]
            release(first)
            release(first)
            status = client.get(f"/library/jobs/{first['id']}").json["job"]
            assert status["status"] == "running" and "subscription" not in status
            release(other)
            fresh = jobs.start_job("vocabulary-coverage", lambda: {"ok": True}, dedupe_key="shared")
            assert fresh["id"] != first["id"]
            queued = jobs.start_job("mining-simulation", worker)
            release(queued)
        finally:
            resume.set()
    assert not published.is_set()
    for item in (first, queued):
        assert jobs.get_job(item["id"])["status"] == "cancelled"
    assert jobs.get_job(fresh["id"])["status"] == "completed"
    release(first)


def test_shutdown_skips_queued_analysis_but_finishes_writes(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from backend.services import job_service as jobs

    resume, ran = Event(), Event()
    with ThreadPoolExecutor(max_workers=1) as pool:
        monkeypatch.setattr(jobs, "_executor", pool)
        write = jobs.start_job("vocabulary-preparation-apply", lambda: {"ok": resume.wait(5)})
        try:
            read = jobs.start_job("mining-recommendations", ran.set)
            jobs.stop_analyses()
        finally:
            resume.set()
    assert not ran.is_set()
    assert "subscription" not in write
    assert jobs.get_job(write["id"])["status"] == "completed"
    assert jobs.get_job(read["id"])["status"] == "cancelled"
