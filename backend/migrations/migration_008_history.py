"""Keep coverage observations alongside the series in library backups."""


def migrate(conn):
    conn.execute("""CREATE TABLE IF NOT EXISTS coverage_history (
        id INTEGER PRIMARY KEY,
        series_id INTEGER NOT NULL REFERENCES series(id) ON DELETE CASCADE,
        observed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        revision TEXT NOT NULL,
        source TEXT NOT NULL,
        known INTEGER NOT NULL,
        total INTEGER NOT NULL,
        complete INTEGER NOT NULL,
        cues INTEGER NOT NULL,
        episodes INTEGER NOT NULL
    )""")
    conn.execute("CREATE INDEX IF NOT EXISTS history_by_series ON coverage_history(series_id, id)")
