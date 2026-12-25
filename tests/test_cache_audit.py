import sqlite3
from contextlib import closing

import pytest

from tools.cache_audit import audit


def test_audit_and_resume_old_quality_cleanup(tmp_path, monkeypatch, capsys):
    with closing(sqlite3.connect(tmp_path / "library.sqlite3")) as db:
        db.execute("CREATE TABLE library_files(path TEXT, file_type TEXT)")
    folder = tmp_path / "recommendation-quality-cache"
    folder.mkdir()
    old = [folder / f"mining-rec-v1-{n:016x}.json" for n in range(2)]
    keep = [folder / "mining-rec-v999-0123456789abcdef.json", folder / "notes.json",
            tmp_path / old[0].name]
    for path in old + keep:
        path.write_bytes(b"{}")
    audit(tmp_path)
    assert "obsolete=4 removed=0" in capsys.readouterr().out
    assert all(path.exists() for path in old)
    unlink = type(folder).unlink

    def interrupt(path):
        if not all(item.exists() for item in old):
            raise PermissionError
        unlink(path)

    with monkeypatch.context() as patch:
        patch.setattr(type(folder), "unlink", interrupt)
        with pytest.raises(PermissionError):
            audit(tmp_path, purge=True)
    audit(tmp_path, purge=True)
    assert not any(path.exists() for path in old)
    audit(tmp_path, purge=True)
    assert all(path.read_bytes() == b"{}" for path in keep)
