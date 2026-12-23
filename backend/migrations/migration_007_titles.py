"""Alternative titles associated with the selected cover."""


def migrate(conn):
    existing = {row[1] for row in conn.execute("PRAGMA table_info(series)")}
    for column in ("native_title", "english_title", "romaji_title"):
        if column not in existing:
            conn.execute(f"ALTER TABLE series ADD COLUMN {column} TEXT")
