from backend.services import job_service as jobs


def test_completed_jobs_expire_but_running_jobs_remain(monkeypatch):
    monkeypatch.setattr(jobs, "_jobs", {"old": {"status": "completed"}, "active": {"status": "running"}})
    monkeypatch.setattr(jobs, "_finished_times", {"old": 0})
    monkeypatch.setattr(jobs.time, "monotonic", lambda: 4000)
    assert jobs.get_job("old") is None
    assert jobs.get_job("active") == {"status": "running"}


def test_capacity_evicts_completed_jobs_first(monkeypatch):
    monkeypatch.setattr(jobs, "MAX_JOBS", 2)
    monkeypatch.setattr(jobs, "_jobs", {
        "old": {"status": "completed"}, "active": {"status": "running"}, "recent": {"status": "completed"},
    })
    monkeypatch.setattr(jobs, "_finished_times", {"old": 1, "recent": 2})
    monkeypatch.setattr(jobs.time, "monotonic", lambda: 3)
    assert jobs.get_job("old") is None
    assert jobs.get_job("active") is not None
    assert jobs.get_job("recent") is not None


def test_job_progress_updates_during_worker(monkeypatch):
    monkeypatch.setattr(jobs, "_jobs", {})
    monkeypatch.setattr(jobs, "_finished_times", {})

    def worker():
        jobs.report_job_progress(2, 5)
        return {"ok": True}

    job = jobs.start_job("library-scan", worker)
    current = job
    for _ in range(100):
        current = jobs.get_job(job["id"])
        if current["status"] == "completed":
            break
        jobs.time.sleep(0.01)
    assert current["status"] == "completed"
    assert current["progress"] == {"processed": 2, "total": 5}
