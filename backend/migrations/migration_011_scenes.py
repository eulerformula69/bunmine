def migrate(conn):
    conn.execute("""
        CREATE TABLE IF NOT EXISTS scenes (
            id TEXT PRIMARY KEY,
            file_id INTEGER NOT NULL,
            episode_id INTEGER NOT NULL,
            label TEXT NOT NULL,
            version TEXT NOT NULL,
            track TEXT,
            start_ms INTEGER NOT NULL,
            end_ms INTEGER NOT NULL,
            transcript TEXT NOT NULL,
            request_json TEXT NOT NULL,
            done INTEGER NOT NULL DEFAULT 0
        )
    """)
