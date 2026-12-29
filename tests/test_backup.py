import json
import sqlite3
from contextlib import closing
from zipfile import ZipFile

import pytest

from backend.backup import create_backup, restore_backup


@pytest.mark.parametrize("plan_format", ["bunmine-plans-v1", "bunmine-plans-v2"])
def test_restore_snapshot_and_retry_without_overwriting(tmp_path, plan_format):
    root = tmp_path / "source"
    root.mkdir()
    with closing(sqlite3.connect(root / "library.sqlite3")) as db:
        db.executescript("""
            CREATE TABLE series(id INTEGER);
            CREATE TABLE episodes(id INTEGER);
            CREATE TABLE mining_exports(token TEXT);
            INSERT INTO mining_exports VALUES ('temporary');
            CREATE TABLE mining_acquire(token TEXT);
            INSERT INTO mining_acquire VALUES ('temporary');
            CREATE TABLE jimaku_cache(id INTEGER);
            INSERT INTO jimaku_cache VALUES (1);
            INSERT INTO series VALUES (42);
        """)
    for name in ("series-names/42.json", "player-settings.json", "anki_highlight/known-basic-words.json",
                 "LibraryCovers/cover.png", "coverage-cache/ignored.json", "anki_highlight/known-anki-words.sqlite3"):
        path = root / name
        path.parent.mkdir(exist_ok=True)
        path.write_text("{}")
    archive = tmp_path / "snapshot.zip"
    plans = tmp_path / "plans.json"
    scope = {"start": 2, "count": 2}
    if plan_format.endswith("-v2"):
        scope["episodeIds"] = [31, 51]
    plan = json.dumps({"scope": scope, "selected": ["cat"], "daily": 10})
    plans.write_text(json.dumps({"format": plan_format, "plans": {"bunmine.preparation.plan.42": plan}}))
    create_backup(root, archive, plans)
    with pytest.raises(FileExistsError):
        create_backup(root, archive)
    target = tmp_path / "restore"
    broken = tmp_path / "bad.zip"
    with ZipFile(archive) as source, ZipFile(broken, "w") as out:
        for name in source.namelist():
            out.writestr(name, source.read(name) if name != "player-settings.json" else b"[]")
    with pytest.raises(ValueError):
        restore_backup(broken, target)
    assert not target.exists()
    restore_backup(archive, target)
    with pytest.raises(FileExistsError):
        restore_backup(archive, target)
    assert (target / "browser-plans.json").read_bytes() == plans.read_bytes()
    assert (target / "series-names/42.json").exists()
    assert (target / "LibraryCovers/cover.png").exists()
    assert (target / "anki_highlight/known-basic-words.json").exists()
    assert not (target / "coverage-cache").exists()
    assert not (target / "anki_highlight/known-anki-words.sqlite3").exists()
    with closing(sqlite3.connect(target / "library.sqlite3")) as db:
        assert db.execute("SELECT id FROM series").fetchall() == [(42,)]
        assert db.execute("SELECT * FROM mining_exports").fetchall() == []
        assert db.execute("SELECT * FROM mining_acquire").fetchall() == []
        assert db.execute("SELECT * FROM jimaku_cache").fetchall() == []
