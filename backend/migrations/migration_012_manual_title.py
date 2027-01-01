"""Keep manually edited titles across scans."""


def migrate(conn):
    if "manual_title" not in {row[1] for row in conn.execute("PRAGMA table_info(series)")}:
        conn.execute("ALTER TABLE series ADD COLUMN manual_title INTEGER NOT NULL DEFAULT 0")
