"""Migration runner."""

from pathlib import Path

from backend.migrations.migration_001_initial import migrate as migrate_001
from backend.migrations.migration_005_episode_file_index import migrate as migrate_005
from backend.migrations.migration_006_episode_exclusion import migrate as migrate_006
from backend.migrations.migration_007_titles import migrate as migrate_007
from backend.migrations.migration_008_history import migrate as migrate_008
from backend.migrations.migration_009_exports import migrate as migrate_009
from backend.migrations.migration_010_progress import migrate as migrate_010
from backend.migrations.migration_011_scenes import migrate as migrate_011
from backend.migrations.migration_012_manual_title import migrate as migrate_012
from backend.repositories.candidate_repository import migrate_candidates, migrate_candidate_revisions
from backend.repositories.connection import get_db


MIGRATIONS = [
    (1, "initial", migrate_001),
    # Keep the existing version gap for compatibility with older databases.
    (3, "mining candidates", migrate_candidates),
    (4, "candidate revisions", migrate_candidate_revisions),
    (5, "episode file index", migrate_005),
    (6, "episode exclusion", migrate_006),
    (7, "series titles", migrate_007),
    (8, "coverage history", migrate_008),
    (9, "candidate exports", migrate_009),
    (10, "progress sessions", migrate_010),
    (11, "saved scenes", migrate_011),
    (12, "manual series titles", migrate_012),
]


def run_migrations(db_path: Path) -> None:
    """Run all pending migrations."""
    with get_db(db_path) as conn:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("BEGIN IMMEDIATE")
        has_schema_meta = conn.execute(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_meta'"
        ).fetchone()
        current_version = 0
        if has_schema_meta:
            row = conn.execute("SELECT value FROM schema_meta WHERE key = 'schema_version'").fetchone()
            if row:
                current_version = int(row["value"])

        for version, _name, migrate_func in MIGRATIONS:
            if version <= current_version:
                continue
            migrate_func(conn)
            conn.execute(
                """
                INSERT INTO schema_meta(key, value)
                VALUES('schema_version', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (str(version),),
            )
            current_version = version
