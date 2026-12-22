"""One-time upgrade from the JSON dictionary and optional SQLite analysis index."""
import gzip
import hashlib
import os
import tempfile
from pathlib import Path
from threading import Lock

from backend.services import anki_analysis_store as store


_migration_lock = Lock()


def _fingerprint(path):
    stat = path.stat()
    return f"1:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}"


def _digest(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def _archive(legacy, digest, backup_dir):
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup = backup_dir / f"known-anki-words-{digest}.json.gz"
    if not backup.exists():
        with tempfile.NamedTemporaryFile(dir=backup_dir, delete=False) as handle:
            temp = Path(handle.name)
        try:
            with gzip.open(temp, "wb", compresslevel=3) as target:
                target.write(legacy.read_bytes())
            os.replace(temp, backup)
        finally:
            temp.unlink(missing_ok=True)
    with gzip.open(backup, "rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != digest:
            raise ValueError("Invalid vocabulary backup")
    if _digest(legacy) != digest:
        raise ValueError("The old vocabulary changed during migration")
    legacy.unlink()


def ensure(path, backup_dir, reader, defaults):
    legacy = path.with_suffix(".json")
    with store.connection(path) as db:
        version = db.execute("PRAGMA user_version").fetchone()[0]
        if version == 1 and not legacy.exists():
            return
        if version not in (0, 1):
            raise ValueError("Unsupported vocabulary database version")

    with _migration_lock:
        _upgrade(path, legacy, backup_dir, reader, defaults)


def _upgrade(path, legacy, backup_dir, reader, defaults):
    with store.connection(path, write=True) as db:
        version = db.execute("PRAGMA user_version").fetchone()[0]
        digest = _digest(legacy) if legacy.exists() else None
        if version == 0:
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if tables - {"snapshot", "notes", "cards"}:
                raise ValueError("Unrecognized vocabulary database")
            if tables and not digest:
                raise ValueError("Missing original Anki vocabulary for migration")
            keep_cards = bool(digest and "snapshot" in tables and db.execute(
                "SELECT 1 FROM snapshot WHERE generation=?", (_fingerprint(legacy),)
            ).fetchone())
            data = reader(legacy) if digest else defaults()
            store.initialize(db, data, digest, keep_cards)
        elif version != 1:
            raise ValueError("Unsupported vocabulary database version")
        elif digest and db.execute("SELECT imported FROM metadata").fetchone()[0] != digest:
            raise ValueError("Another version of Bunmine wrote a different JSON vocabulary")
    # The migration transaction has committed. A failed archive is safe to retry.
    if digest and legacy.exists():
        _archive(legacy, digest, backup_dir)
