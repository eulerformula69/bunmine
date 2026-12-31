import json
import time
import uuid

from backend.repositories.connection import get_db


def migrate_candidates(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS mining_candidates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            snapshot TEXT NOT NULL,
            source_identity TEXT NOT NULL,
            episode_id INTEGER,
            status TEXT NOT NULL DEFAULT 'pending'
                CHECK(status IN ('pending', 'accepted', 'rejected')),
            anki_note_id INTEGER UNIQUE,
            created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
    """)
    conn.execute("CREATE INDEX IF NOT EXISTS idx_candidates_status ON mining_candidates(status, id)")
    conn.execute("""
        CREATE TABLE IF NOT EXISTS mining_acquire (
            singleton INTEGER PRIMARY KEY CHECK(singleton = 1),
            candidate_id INTEGER NOT NULL,
            token TEXT NOT NULL,
            expires REAL NOT NULL
        )
    """)


def migrate_candidate_revisions(conn):
    columns = {row["name"] for row in conn.execute("PRAGMA table_info(mining_candidates)")}
    if "revision" not in columns:
        conn.execute("ALTER TABLE mining_candidates ADD COLUMN revision INTEGER NOT NULL DEFAULT 0")


def decode(row):
    result = dict(row)
    result["snapshot"] = json.loads(result["snapshot"])
    return result


def list_candidates(db_path):
    with get_db(db_path) as conn:
        return [
            decode(row) for row in conn.execute("SELECT * FROM mining_candidates WHERE status = 'pending' ORDER BY id")
        ]


def get_candidate(db_path, candidate_id):
    with get_db(db_path) as conn:
        row = conn.execute("SELECT * FROM mining_candidates WHERE id = ?", (candidate_id,)).fetchone()
        if not row:
            raise ValueError("Candidate not found")
        return decode(row)


def create_candidate(db_path, snapshot, identity, episode_id):
    with get_db(db_path, immediate=True) as conn:
        if snapshot.get("kind") == "asr-fragment" and snapshot.get("captureId"):
            for row in conn.execute(
                "SELECT * FROM mining_candidates WHERE source_identity=? AND episode_id IS ?",
                (identity, episode_id),
            ):
                if json.loads(row["snapshot"]).get("captureId") == snapshot["captureId"]:
                    return decode(row)
        if snapshot.get("recommendationId"):
            for row in conn.execute(
                "SELECT * FROM mining_candidates WHERE source_identity=? AND episode_id IS ?",
                (identity, episode_id),
            ):
                previous = json.loads(row["snapshot"])
                if previous.get("recommendationId") == snapshot["recommendationId"]:
                    return decode(row)
                if row["status"] == "pending" and all(previous.get(k) == snapshot.get(k) for k in (
                    "selectedWord", "combinedText", "audioStart", "audioEnd"
                )):
                    return decode(row)
        cursor = conn.execute(
            "INSERT INTO mining_candidates(snapshot, source_identity, episode_id) VALUES (?, ?, ?)",
            (json.dumps(snapshot, ensure_ascii=False), identity, episode_id),
        )
        candidate_id = cursor.lastrowid
    return get_candidate(db_path, candidate_id)


def change_candidate(db_path, candidate_id, action, token=None, note_id=None, revision=None):
    with get_db(db_path, immediate=True) as conn:
        now = time.time()
        conn.execute("DELETE FROM mining_acquire WHERE expires < ?", (now,))
        row = conn.execute("SELECT * FROM mining_candidates WHERE id = ?", (candidate_id,)).fetchone()
        if not row or row["status"] != "pending":
            raise ValueError("Candidate is no longer pending")
        conn.execute("DELETE FROM mining_exports WHERE expires < ?", (now,))
        export = conn.execute("SELECT token FROM mining_exports WHERE candidate_id=?", (candidate_id,)).fetchone()
        if export:
            if token != export["token"]:
                raise ValueError("Media export is in progress")
            if action in {"renew", "export"}:
                conn.execute("UPDATE mining_exports SET expires=? WHERE candidate_id=?", (now + 120, candidate_id))
                return {}
            if action not in {"release", "accept"}:
                raise ValueError("Media export is in progress")
            if action == "accept":
                conn.execute("UPDATE mining_candidates SET status='accepted', updated_at=CURRENT_TIMESTAMP WHERE id=?",
                             (candidate_id,))
            conn.execute("DELETE FROM mining_exports WHERE candidate_id=?", (candidate_id,))
            return {}
        lock = conn.execute("SELECT * FROM mining_acquire").fetchone()
        if action == "claim":
            if revision is not None and revision != row["revision"]:
                raise ValueError("The candidate changed in another tab. Select it again.")
            if lock:
                raise ValueError("Another candidate is active. Finish it or wait two minutes.")
            token = uuid.uuid4().hex
            conn.execute("INSERT INTO mining_acquire VALUES (1, ?, ?, ?)", (candidate_id, token, now + 120))
            return {"token": token, "ankiNoteId": row["anki_note_id"]}
        if action == "reject":
            if lock and lock["candidate_id"] == candidate_id:
                conn.execute("DELETE FROM mining_acquire")
            conn.execute(
                "UPDATE mining_candidates SET status = 'rejected', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (candidate_id,),
            )
            return {}
        if not lock or lock["candidate_id"] != candidate_id or lock["token"] != token:
            raise ValueError("The review session expired. Try again.")
        if action == "renew":
            conn.execute("UPDATE mining_acquire SET expires = ?", (now + 120,))
        elif action == "bind":
            if not isinstance(note_id, int) or isinstance(note_id, bool) or note_id <= 0:
                raise ValueError("Invalid Anki note ID")
            if row["anki_note_id"] and row["anki_note_id"] != note_id:
                raise ValueError("Candidate already has a different Anki note")
            conn.execute("UPDATE mining_candidates SET anki_note_id = ? WHERE id = ?", (note_id, candidate_id))
        elif action == "export":
            if not row["anki_note_id"]:
                raise ValueError("Anki note ID is required")
            conn.execute("INSERT INTO mining_exports VALUES (?, ?, ?)", (candidate_id, token, now + 120))
            conn.execute("DELETE FROM mining_acquire")
        elif action == "accept":
            if not row["anki_note_id"]:
                raise ValueError("Anki note ID is required")
            conn.execute(
                "UPDATE mining_candidates SET status = 'accepted', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
                (candidate_id,),
            )
            conn.execute("DELETE FROM mining_acquire")
        elif action == "release":
            conn.execute("DELETE FROM mining_acquire")
        else:
            raise ValueError("Unknown candidate action")
        return {}


def update_context(db_path, candidate_id, revision, transform):
    with get_db(db_path, immediate=True) as conn:
        row = conn.execute("SELECT * FROM mining_candidates WHERE id = ?", (candidate_id,)).fetchone()
        if not row or row["status"] != "pending":
            raise ValueError("Candidate is no longer pending")
        if isinstance(revision, bool) or not isinstance(revision, int) or revision != row["revision"]:
            raise ValueError("The candidate changed in another tab. Select it again.")
        if conn.execute("SELECT 1 FROM mining_acquire WHERE expires >= ?", (time.time(),)).fetchone():
            raise ValueError("Finish the active Anki action before editing context")
        if conn.execute("SELECT 1 FROM mining_exports WHERE candidate_id=? AND expires>=?",
                        (candidate_id, time.time())).fetchone():
            raise ValueError("Media export is in progress")
        snapshot = json.loads(row["snapshot"])
        updated = transform(snapshot)
        conn.execute(
            """UPDATE mining_candidates SET snapshot = ?, revision = revision + 1,
                     updated_at = CURRENT_TIMESTAMP WHERE id = ?""",
            (json.dumps(updated, ensure_ascii=False), candidate_id),
        )
        return decode(conn.execute("SELECT * FROM mining_candidates WHERE id = ?", (candidate_id,)).fetchone())


def recommendation_candidate_rows(db_path):
    with get_db(db_path) as conn:
        return conn.execute(
            "SELECT episode_id, status, snapshot FROM mining_candidates WHERE status IN ('pending', 'rejected')"
        ).fetchall()


def recommendation_candidate_revisions(db_path):
    with get_db(db_path) as conn:
        return conn.execute(
            "SELECT id, status, revision FROM mining_candidates WHERE status IN ('pending', 'rejected') ORDER BY id"
        ).fetchall()
