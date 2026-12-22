import threading
import uuid
import time
import logging
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, UTC
from collections.abc import Callable


_jobs: dict[str, dict] = {}
_jobs_lock = threading.Lock()
_finished_times: dict[str, float] = {}
_current_job = threading.local()
_active_keys: dict[tuple[str, str], str] = {}
MAX_WORKERS = 4
_executor = ThreadPoolExecutor(max_workers=MAX_WORKERS, thread_name_prefix="bunmine-job")
JOB_TTL_SECONDS = 3600
MAX_JOBS = 200


def _prune_jobs(*, reserve: int = 0) -> None:
    now = time.monotonic()
    for job_id, finished in list(_finished_times.items()):
        if now - finished >= JOB_TTL_SECONDS:
            _jobs.pop(job_id, None)
            _finished_times.pop(job_id, None)
    for job_id in list(_finished_times):
        if len(_jobs) + reserve <= MAX_JOBS:
            break
        _jobs.pop(job_id, None)
        _finished_times.pop(job_id, None)


def _now_iso() -> str:
    return datetime.now(UTC).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def completed_job(kind: str, result: dict) -> dict:
    """Publish a cached result without submitting a worker.

    This preserves the job-status API for existing clients. Callers must
    validate the source revision before publishing the cached result.
    """
    job_id = uuid.uuid4().hex
    now = _now_iso()
    job = {
        "id": job_id, "kind": kind, "status": "completed",
        "createdAt": now, "startedAt": now, "finishedAt": now,
        "progress": None, "result": result, "error": None,
    }
    with _jobs_lock:
        _prune_jobs(reserve=1)
        if len(_jobs) >= MAX_JOBS:
            raise ValueError("Too many active jobs. Wait for a job to finish.")
        _jobs[job_id] = job
        _finished_times[job_id] = time.monotonic()
    return dict(job)


def start_job(kind: str, worker: Callable[[], dict], *, dedupe_key: str | None = None) -> dict:
    """Start a bounded background job, reusing an active matching read-only request.

    Callers must provide dedupe_key only for operations safe to share. Completed or
    failed jobs are never reused; a fresh request always starts new work.
    """
    job_id = uuid.uuid4().hex
    job = {
        "id": job_id,
        "kind": kind,
        "status": "queued",
        "createdAt": _now_iso(),
        "startedAt": None,
        "finishedAt": None,
        "progress": None,
        "result": None,
        "error": None,
    }

    key = (kind, dedupe_key) if dedupe_key is not None else None
    with _jobs_lock:
        if key is not None:
            active_id = _active_keys.get(key)
            active = _jobs.get(active_id) if active_id else None
            if active and active["status"] in {"queued", "running"}:
                return dict(active)
            _active_keys.pop(key, None)
        _prune_jobs(reserve=1)
        if len(_jobs) >= MAX_JOBS:
            raise ValueError("Too many active jobs. Wait for a job to finish.")
        _jobs[job_id] = job
        if key is not None:
            _active_keys[key] = job_id

    def run() -> None:
        with _jobs_lock:
            _jobs[job_id]["status"] = "running"
            _jobs[job_id]["startedAt"] = _now_iso()

        _current_job.id = job_id
        try:
            result = worker()
            with _jobs_lock:
                _jobs[job_id]["status"] = "completed" if result.get("ok", True) else "failed"
                _jobs[job_id]["result"] = result
                _jobs[job_id]["error"] = result.get("error")
                _jobs[job_id]["finishedAt"] = _now_iso()
                _finished_times[job_id] = time.monotonic()
        except Exception as err:
            logging.getLogger(__name__).error("Job %s failed", job_id, exc_info=(type(err), err, err.__traceback__))
            with _jobs_lock:
                _jobs[job_id]["status"] = "failed"
                _jobs[job_id]["error"] = f"Job failed. Reference: {job_id}"
                _jobs[job_id]["finishedAt"] = _now_iso()
                _finished_times[job_id] = time.monotonic()
        finally:
            _current_job.id = None
            if key is not None:
                with _jobs_lock:
                    if _active_keys.get(key) == job_id:
                        del _active_keys[key]

    try:
        _executor.submit(run)
    except Exception:
        with _jobs_lock:
            _jobs.pop(job_id, None)
            if key is not None and _active_keys.get(key) == job_id:
                del _active_keys[key]
        raise
    return get_job(job_id)


def report_job_progress(processed: int, total: int | None = None) -> None:
    """Update progress for the currently executing background job."""
    job_id = getattr(_current_job, "id", None)
    if not job_id:
        return
    with _jobs_lock:
        job = _jobs.get(job_id)
        if not job:
            return
        job["progress"] = {
            "processed": max(0, int(processed)),
            "total": max(0, int(total)) if total is not None else None,
        }


def get_job(job_id: str) -> dict | None:
    with _jobs_lock:
        _prune_jobs()
        job = _jobs.get(job_id)
        return dict(job) if job else None
