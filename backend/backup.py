"""Offline snapshot and restore. Publish only verified files, never replace a live library."""
import argparse
from contextlib import closing
from hashlib import sha256
import json
from ntpath import isreserved
from pathlib import Path
import re
import sqlite3
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZIP_DEFLATED

from backend.settings import load_settings

_FILES = (
    "player-settings.json",
    "dedupe_index.json",
    "anki_highlight/known-basic-words.json",
    "anki_highlight/anki-highlight-settings.json",
)
_DB = "library.sqlite3"
_PLANS = "browser-plans.json"


def _allowed(name):
    return name in (*_FILES, _DB, _PLANS) or re.fullmatch(
        r"series-names/[0-9]+\.json|LibraryCovers/[\w .-]+\.(?:jpg|jpeg|webp|png|gif)|frequency/[\w .-]+\.json",
        name, re.I,
    )


def _validate_database(path):
    with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as db:
        if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
            raise ValueError("Invalid SQLite snapshot")
        db.execute("SELECT id FROM series LIMIT 0")
        db.execute("SELECT id FROM episodes LIMIT 0")


def _unpack(archive, target):
    with ZipFile(archive) as source:
        manifest = json.loads(source.read("manifest.json"))
        files = manifest["files"]
        names = source.namelist()
        if (manifest["version"] != 1 or not isinstance(files, dict) or _DB not in files
                or set(names) != {*files, "manifest.json"}
                or len({n.casefold() for n in names}) != len(names)):
            raise ValueError("Invalid backup manifest")
        for name, digest in files.items():
            path = target / name
            if not _allowed(name) or isreserved(name):
                raise ValueError("Unexpected backup file")
            data = source.read(name)
            if sha256(data).hexdigest() != digest:
                raise ValueError(f"Checksum mismatch: {name}")
            if name.endswith(".json"):
                json.loads(data)
            path.parent.mkdir(exist_ok=True, parents=True)
            with path.open("xb") as out:
                out.write(data)
    _validate_database(target / _DB)


def create_backup(root, archive, plans=None):
    root = root.resolve()
    if archive.exists():
        raise FileExistsError(archive)
    archive.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=archive.parent) as temp:
        stage = Path(temp).resolve()
        snapshot = stage / _DB
        with closing(sqlite3.connect((root / _DB).as_uri() + "?mode=ro", uri=True)) as source, \
                closing(sqlite3.connect(snapshot)) as dest:
            source.backup(dest)
            for table in ("jimaku_cache", "mining_acquire", "mining_exports"):
                if dest.execute("SELECT 1 FROM sqlite_master WHERE name=?", (table,)).fetchone():
                    dest.execute(f"DELETE FROM {table}")
            if dest.total_changes:
                dest.commit()
                dest.execute("VACUUM")
        sources = {_DB: snapshot}
        for name in _FILES:
            if (root / name).is_file():
                sources[name] = root / name
        for folder in ("series-names", "LibraryCovers", "frequency"):
            for path in (root / folder).glob("*"):
                if path.is_file() and _allowed(path.relative_to(root).as_posix()):
                    sources[path.relative_to(root).as_posix()] = path
        if plans:
            if json.loads(plans.read_bytes()).get("format") not in ("bunmine-plans-v1", "bunmine-plans-v2"):
                raise ValueError("Invalid browser plans")
            sources[_PLANS] = plans
        bundle = stage / "snapshot.zip"
        hashes = {}
        with ZipFile(bundle, "x", ZIP_DEFLATED) as out:
            for name, path in sources.items():
                if name not in (_DB, _PLANS) and not path.resolve().is_relative_to(root):
                    raise ValueError("Source outside data directory")
                data = path.read_bytes()
                hashes[name] = sha256(data).hexdigest()
                out.writestr(name, data)
            out.writestr("manifest.json", json.dumps({"version": 1, "files": hashes}))
        _unpack(bundle, stage / "check")
        bundle.rename(archive)


def restore_backup(archive, destination):
    if destination.exists():
        raise FileExistsError(destination)
    destination.parent.mkdir(exist_ok=True, parents=True)
    with TemporaryDirectory(dir=destination.parent) as temp:
        stage = Path(temp).resolve() / "data"
        _unpack(archive, stage)
        stage.rename(destination)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    create = commands.add_parser("create")
    create.add_argument("archive", type=Path)
    create.add_argument("--plans", type=Path)
    restore = commands.add_parser("restore")
    restore.add_argument("archive", type=Path)
    restore.add_argument("destination", type=Path)
    args = parser.parse_args()
    if args.action == "create":
        create_backup(load_settings().data_dir, args.archive, args.plans)
        print("Verified backup:", args.archive.resolve())
    else:
        restore_backup(args.archive, args.destination)
        print("Restored to:", args.destination.resolve())


if __name__ == "__main__":
    main()
