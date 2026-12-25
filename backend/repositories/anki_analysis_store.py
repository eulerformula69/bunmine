"""SQLite storage for the player and vocabulary analysis."""
import hashlib
from functools import lru_cache
import json
import sqlite3
from contextlib import closing, contextmanager

from backend.anki_fields import note_reading, reading_statuses


def _encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


@contextmanager
def connection(path, *, write=False):
    with closing(sqlite3.connect(path, timeout=30)) as db, db:
        db.execute("PRAGMA foreign_keys=ON")
        db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield db


def initialize(db, data, legacy_digest, keep_cards):
    # Version zero is the former disposable analysis index.
    db.execute("DROP TABLE IF EXISTS snapshot")
    db.execute("CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, words TEXT, reading TEXT)")
    db.execute("CREATE TABLE IF NOT EXISTS cards (id INTEGER PRIMARY KEY, nid INTEGER, deck TEXT, status TEXT)")
    db.execute("CREATE INDEX IF NOT EXISTS cards_note ON cards(nid)")
    db.execute("CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK(id=1), settings TEXT, imported TEXT)")
    db.execute("CREATE TABLE note_fields (digest BLOB PRIMARY KEY, payload TEXT NOT NULL)")
    db.execute("""CREATE TABLE vocabulary (
        word TEXT PRIMARY KEY, info TEXT NOT NULL, reading TEXT NOT NULL,
        fields BLOB REFERENCES note_fields(digest)
    )""")
    db.execute("INSERT INTO metadata VALUES (1, ?, ?)", (_metadata(data), legacy_digest))
    if not keep_cards:
        db.execute("DELETE FROM cards")
        db.execute("DELETE FROM notes")
    _save_words(db, data["words"])
    if _read(db, "full") != data:
        raise ValueError("Anki vocabulary migration failed verification")
    db.execute("PRAGMA user_version=1")


def _metadata(data):
    return _encode({k: v for k, v in data.items() if k != "words"})


def _save_words(db, words):
    existing = {row[0] for row in db.execute("SELECT digest FROM note_fields")} if len(words) > 1 else set()
    for word, value in words.items():
        if not isinstance(value, dict):
            raise ValueError("Invalid Anki word record")
        info = dict(value)
        digest = None
        if "fields" in info:
            encoded = _encode(info.pop("fields"))
            digest = hashlib.sha256(encoded.encode()).digest()
            if digest not in existing:
                db.execute("INSERT OR IGNORE INTO note_fields VALUES (?, ?)", (digest, encoded))
                existing.add(digest)
        db.execute("""INSERT INTO vocabulary VALUES (?, ?, ?, ?)
                      ON CONFLICT(word) DO UPDATE SET info=excluded.info, reading=excluded.reading,
                      fields=excluded.fields
                      WHERE info IS NOT excluded.info OR reading IS NOT excluded.reading
                      OR fields IS NOT excluded.fields""",
                   (word, _encode(info), note_reading(value.get("fields")), digest))


def _save_notes(db, notes):
    db.executemany("""INSERT INTO notes VALUES (?, ?, ?)
                      ON CONFLICT(id) DO UPDATE SET words=excluded.words, reading=excluded.reading
                      WHERE words IS NOT excluded.words OR reading IS NOT excluded.reading""", (
        (nid, _encode(note.words), note_reading(note.fields)) for nid, note in notes.items()
    ))
    db.executemany("""INSERT INTO cards VALUES (?, ?, ?, ?)
                      ON CONFLICT(id) DO UPDATE SET nid=excluded.nid, deck=excluded.deck, status=excluded.status
                      WHERE nid IS NOT excluded.nid OR deck IS NOT excluded.deck OR status IS NOT excluded.status""", (
        (cid, nid, deck, status) for nid, note in notes.items()
        for cid, (deck, status) in note.cards.items()
    ))


def save(path, data, notes=None, *, partial=False):
    with connection(path, write=True) as db:
        if partial:
            if notes:
                db.executemany("DELETE FROM cards WHERE nid=?", ((nid,) for nid in notes))
        else:
            # Snapshot keys arrive as strings, but the SQLite note IDs are integers.
            current = notes or {}
            for table, column, keys in (
                ("cards", "id", {cid for note in current.values() for cid in note.cards}),
                ("notes", "id", {int(nid) for nid in current}),
                ("vocabulary", "word", data["words"].keys()),
            ):
                removed = [row for row in db.execute(f"SELECT {column} FROM {table}") if row[0] not in keys]
                db.executemany(f"DELETE FROM {table} WHERE {column}=?", removed)
        db.execute("UPDATE metadata SET settings=?1 WHERE id=1 AND settings IS NOT ?1", (_metadata(data),))
        _save_words(db, data["words"])
        if notes:
            _save_notes(db, notes)
        # Keep unchanged note fields on disk across full refreshes.
        db.execute("DELETE FROM note_fields WHERE digest NOT IN "
                   "(SELECT fields FROM vocabulary WHERE fields IS NOT NULL)")
        return db.execute("SELECT COUNT(*) FROM vocabulary").fetchone()[0]


def _analysis_fields(raw):
    info = json.loads(raw)
    return {k: info[k] for k in ("status", "readingStatuses", "cardIds", "noteId", "deck") if k in info}


_cached_fields = lru_cache(maxsize=16384)(_analysis_fields)


def _read(db, view, keys=None):
    meta = json.loads(db.execute("SELECT settings FROM metadata WHERE id=1").fetchone()[0])
    query = "SELECT word, info, reading FROM vocabulary"
    if view == "full":
        query = """SELECT word, info, reading, payload FROM vocabulary
                   LEFT JOIN note_fields ON digest=fields"""
    if keys:
        query += " WHERE word IN (" + ",".join("?" for _ in keys) + ")"
    query += " ORDER BY vocabulary.rowid"
    words = {}
    for word, raw, reading, *fields in db.execute(query, keys or ()):
        if view == "full":
            info = json.loads(raw)
            if fields and fields[0] is not None:
                info["fields"] = json.loads(fields[0])
        else:
            info = dict(_cached_fields(raw) if len(raw) <= 2048 else _analysis_fields(raw))
            for key in ("readingStatuses", "cardIds"):
                if isinstance(info.get(key), (dict, list)):
                    info[key] = info[key].copy()
            if reading:
                info["fields"] = {"Reading": reading}
        if view == "player":
            choices = reading_statuses(info)
            info = {"status": info.get("status", "unknown")}
            if choices:
                info["readingStatuses"] = choices
        words[word] = info
    return {**meta, "words": words}


def load(path, view="full", *, keys=None):
    with connection(path) as db:
        return _read(db, view, keys)


def schema_version(db):
    return db.execute("PRAGMA user_version").fetchone()[0]


def table_names(db):
    return {row[0] for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def has_snapshot(db, generation):
    return db.execute("SELECT 1 FROM snapshot WHERE generation=?", (generation,)).fetchone() is not None


def imported_digest(db):
    return db.execute("SELECT imported FROM metadata").fetchone()[0]
