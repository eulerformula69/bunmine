"""Transactional, rebuildable SQLite index bound to one atomic JSON export."""
import json
import sqlite3
from contextlib import closing
from functools import lru_cache

from backend.services.anki_readings import note_reading


def generation(path):
    stat = path.stat()
    return f"1:{stat.st_ino}:{stat.st_size}:{stat.st_mtime_ns}"


def project(data):
    words = {}
    for key, info in data["words"].items():
        if isinstance(info, dict):
            words[key] = {k: info[k] for k in ("status", "readingStatuses", "cardIds", "noteId", "deck") if k in info}
            reading = note_reading(info.get("fields"))
            if reading:
                words[key]["fields"] = {"Reading": reading}
    return {**data, "words": words}


def save(path, data, notes):
    snapshot = project(data)
    with closing(sqlite3.connect(path.with_suffix(".sqlite3"))) as db, db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("CREATE TABLE IF NOT EXISTS snapshot (generation TEXT PRIMARY KEY, payload TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, words TEXT, reading TEXT)")
        db.execute("CREATE TABLE IF NOT EXISTS cards (id INTEGER PRIMARY KEY, nid INTEGER, deck TEXT, status TEXT)")
        db.execute("DELETE FROM snapshot")
        db.execute("DELETE FROM notes")
        db.execute("DELETE FROM cards")
        db.execute("INSERT INTO snapshot VALUES (?, ?)", (generation(path), json.dumps(snapshot, ensure_ascii=False)))
        db.executemany("INSERT INTO notes VALUES (?, ?, ?)", (
            (nid, json.dumps(note.words, ensure_ascii=False), note_reading(note.fields))
            for nid, note in notes.items()
        ))
        db.executemany("INSERT INTO cards VALUES (?, ?, ?, ?)", (
            (cid, nid, deck, status) for nid, note in notes.items()
            for cid, (deck, status) in note.cards.items()
        ))


@lru_cache(maxsize=2)
def load(path, version, reader):
    database = path.with_suffix(".sqlite3")
    if database.exists():
        try:
            with closing(sqlite3.connect(database.as_uri() + "?mode=ro", uri=True)) as db:
                row = db.execute("SELECT payload FROM snapshot WHERE generation=?", (version,)).fetchone()
                if row:
                    return json.loads(row[0])
        except (sqlite3.Error, ValueError):
            pass
    return project(reader(path))
