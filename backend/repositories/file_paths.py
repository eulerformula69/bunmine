"""Path updates within the caller's library transaction."""


def missing_media(conn, series_id):
    if not conn.execute("SELECT 1 FROM series WHERE id = ?", (series_id,)).fetchone():
        return None
    return conn.execute(
        """SELECT id, path, relative_path, file_type FROM library_files
           WHERE series_id = ? AND file_type IN ('video', 'subtitle') AND file_exists = 0
           ORDER BY file_type, relative_path""",
        (series_id,),
    ).fetchall()


def relink(conn, file_id, path, relative):
    conn.execute(
        """UPDATE library_files SET path = ?, relative_path = ?, file_exists = 1,
           missing_since = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?""",
        (path, relative, file_id),
    )


def covers(conn):
    return conn.execute("SELECT id, path, relative_path FROM library_files WHERE file_type = 'cover'").fetchall()


def update_cover(conn, file_id, path, relative):
    conn.execute("UPDATE library_files SET path = ?, relative_path = ? WHERE id = ?", (path, relative, file_id))
