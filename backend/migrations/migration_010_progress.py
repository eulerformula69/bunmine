"""Bounded ordering and replay protection for progress snapshots."""


def migrate(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS progress_sessions (
        episode_id INTEGER PRIMARY KEY REFERENCES episodes(id) ON DELETE CASCADE,
        issued INTEGER NOT NULL,
        active INTEGER NOT NULL DEFAULT 0,
        sequence INTEGER NOT NULL DEFAULT 0,
        watched REAL NOT NULL DEFAULT 0
    )""")
