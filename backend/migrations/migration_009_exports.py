"""Protect each bound candidate independently while Anki media is exported."""


def migrate(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS mining_exports (
        candidate_id INTEGER PRIMARY KEY REFERENCES mining_candidates(id) ON DELETE CASCADE,
        token TEXT NOT NULL,
        expires REAL NOT NULL
    )""")
