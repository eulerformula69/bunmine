from backend.services import job_service as jobs


def test_completed_job_publishes_without_a_worker(monkeypatch):
    monkeypatch.setattr(jobs, "_jobs", {})
    monkeypatch.setattr(jobs, "_finished_times", {})
    payload = {"ok": True, "revision": "snapshot"}
    job = jobs.completed_job("analysis", payload)
    assert job["status"] == "completed"
    assert job["result"] == payload
    assert jobs.get_job(job["id"]) == job
    assert job["finishedAt"] is not None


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


def test_active_jobs_with_same_key_are_reused(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    monkeypatch.setattr(jobs, "_jobs", {})
    monkeypatch.setattr(jobs, "_finished_times", {})
    monkeypatch.setattr(jobs, "_active_keys", {})
    entered = Event()
    release = Event()

    def worker():
        entered.set()
        assert release.wait(5)
        return {"ok": True}

    with ThreadPoolExecutor(max_workers=2) as executor:
        monkeypatch.setattr(jobs, "_executor", executor)
        try:
            first = jobs.start_job("analysis", worker, dedupe_key="same")
            assert entered.wait(5)
            duplicate = jobs.start_job("analysis", worker, dedupe_key="same")
            distinct = jobs.start_job("analysis", worker, dedupe_key="different")
            assert duplicate["id"] == first["id"]
            assert distinct["id"] != first["id"]
        finally:
            release.set()

    assert jobs.get_job(first["id"])["status"] == "completed"
    with ThreadPoolExecutor(max_workers=2) as executor:
        monkeypatch.setattr(jobs, "_executor", executor)
        fresh = jobs.start_job("analysis", lambda: {"ok": True}, dedupe_key="same")
        assert fresh["id"] != first["id"]


def test_jobs_wait_when_all_workers_are_busy(monkeypatch):
    from concurrent.futures import ThreadPoolExecutor
    from threading import Event

    monkeypatch.setattr(jobs, "_jobs", {})
    monkeypatch.setattr(jobs, "_finished_times", {})
    monkeypatch.setattr(jobs, "_active_keys", {})
    release = Event()
    entered = [Event() for _ in range(jobs.MAX_WORKERS + 1)]

    def worker(index):
        entered[index].set()
        assert release.wait(5)
        return {"ok": True}

    with ThreadPoolExecutor(max_workers=jobs.MAX_WORKERS) as executor:
        monkeypatch.setattr(jobs, "_executor", executor)
        try:
            active = [jobs.start_job("analysis", lambda i=i: worker(i))
                      for i in range(jobs.MAX_WORKERS)]
            for event in entered[:-1]:
                assert event.wait(5)
            queued = jobs.start_job("analysis", lambda: worker(jobs.MAX_WORKERS))
            assert jobs.get_job(queued["id"])["status"] == "queued"
            assert not entered[-1].is_set()
        finally:
            release.set()

    assert entered[-1].is_set()
    for job in [*active, queued]:
        assert jobs.get_job(job["id"])["status"] == "completed"
