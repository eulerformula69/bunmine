from backend.repositories.connection import get_db
from backend.repositories.library_repository import (
    get_library_series_detail,
    get_library_series_list,
    init_library_db,
)
from backend.repositories.playback_repository import (
    save_episode_progress,
    set_episode_completed,
)
from backend.services.library_service import relink_library_series_files
from backend.library_deletion import delete_library_series
from backend.repositories.playback_repository import get_episode_playback


def seed_series_with_episode(db_path, media_root, *, with_subtitle=True):
    video_path = media_root / "Show" / "Show - 01.mkv"
    subtitle_path = media_root / "Show" / "Show - 01.srt"
    video_path.parent.mkdir(parents=True, exist_ok=True)
    video_path.write_bytes(b"video")
    if with_subtitle:
        subtitle_path.write_text("subtitle", encoding="utf-8")

    with get_db(db_path) as conn:
        series_id = conn.execute(
            "INSERT INTO series(title, normalized_title, sort_title) VALUES(?, ?, ?)",
            ("Show", "show", "show"),
        ).lastrowid
        episode_id = conn.execute(
            """
            INSERT INTO episodes(series_id, normalized_key, title, episode_number, season_number, duration_seconds)
            VALUES(?, ?, ?, ?, ?, ?)
            """,
            (series_id, "show|s1|e1", "Episode 01", 1.0, 1, 120.0),
        ).lastrowid
        conn.execute(
            """
            INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists, is_primary)
            VALUES(?, ?, 'video', ?, ?, 1, 1)
            """,
            (series_id, episode_id, str(video_path), str(video_path.relative_to(media_root))),
        )
        if with_subtitle:
            conn.execute(
                """
                INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists, is_primary)
                VALUES(?, ?, 'subtitle', ?, ?, 1, 1)
                """,
                (series_id, episode_id, str(subtitle_path), str(subtitle_path.relative_to(media_root))),
            )
    return series_id, episode_id, video_path, subtitle_path


def test_save_episode_progress_accumulates_watched_seconds(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    init_library_db(db_path)

    with get_db(db_path) as conn:
        series_id = conn.execute(
            "INSERT INTO series(title, normalized_title) VALUES(?, ?)",
            ("Show", "show"),
        ).lastrowid
        episode_id = conn.execute(
            "INSERT INTO episodes(series_id, normalized_key, title) VALUES(?, ?, ?)",
            (series_id, "show|s1|e1", "Episode 01"),
        ).lastrowid

    first = save_episode_progress(db_path, episode_id, 10, 120, 5, False)
    second = save_episode_progress(db_path, episode_id, 20, 120, 7, True)

    assert first["found"] is True
    assert second["progress"]["current_time_seconds"] == 20
    assert second["progress"]["watched_seconds"] == 12
    assert second["progress"]["completed"] == 1


def test_library_series_list_and_detail_report_link_status_and_counts(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    init_library_db(db_path)
    series_id, episode_id, *_ = seed_series_with_episode(db_path, media_root)
    save_episode_progress(db_path, episode_id, 30, 120, 30, True)

    with get_db(db_path) as conn:
        conn.execute(
            "INSERT INTO cards(series_id, episode_id, note_id, word, sentence) VALUES(?, ?, ?, ?, ?)",
            (series_id, episode_id, "note-1", "言葉", "言葉です"),
        )

    series = get_library_series_list(db_path)[0]
    detail = get_library_series_detail(db_path, series_id)

    assert series["linkStatus"] == "linked"
    assert series["episodesCount"] == 1
    assert series["completedEpisodes"] == 1
    assert series["cardsCount"] == 1
    assert series["minedWordsCount"] == 1
    assert series["lastWatchedAt"] is not None
    assert series["currentTimeSeconds"] == 0
    assert detail["series"]["linkStatus"] == "linked"
    assert detail["episodes"][0]["linkStatus"] == "linked"
    assert detail["episodes"][0]["videoFilename"].endswith("Show - 01.mkv")


def test_catalog_resume_selects_same_playable_episode_as_details_order(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    init_library_db(db_path)
    episode_ids = {}

    with get_db(db_path) as conn:
        series_id = conn.execute(
            "INSERT INTO series(title, normalized_title) VALUES('Show', 'show')"
        ).lastrowid
        for number in (7, 3, 5, 1, 2, 4):
            episode_id = conn.execute(
                """INSERT INTO episodes(
                    series_id, normalized_key, title, season_number, episode_number, is_ignored
                ) VALUES(?, ?, ?, 1, ?, ?)""",
                (series_id, f"show|s1|e{number}", f"Episode {number}", number, int(number == 1)),
            ).lastrowid
            episode_ids[number] = episode_id
            video_name = f"Episode {number}.mkv"
            if number != 2:
                (tmp_path / video_name).write_bytes(b"fixture video")
            conn.execute(
                """INSERT INTO library_files(
                    series_id, episode_id, file_type, path, relative_path, file_exists, is_primary
                ) VALUES(?, ?, 'video', ?, ?, ?, 1)""",
                (series_id, episode_id, str(tmp_path / video_name), video_name, int(number != 2)),
            )

    for number, seconds in [(1, 1200), (2, 1140), (3, 180), (4, 1300), (7, 1020)]:
        save_episode_progress(db_path, episode_ids[number], seconds, 1440, seconds, number == 4)

    series = get_library_series_list(db_path)[0]
    detail = get_library_series_detail(db_path, series_id)["episodes"]
    assert [episode["episodeNumber"] for episode in detail] == [1, 2, 3, 4, 5, 7]
    assert detail[0]["isIgnored"] and not detail[1]["hasVideo"]
    assert series["currentTimeSeconds"] == detail[2]["currentTimeSeconds"] == 180
    assert series["resumeEpisode"]["id"] == detail[2]["id"] == episode_ids[3]
    assert series["resumeEpisode"]["episodeNumber"] == 3
    assert series["resumeEpisode"]["seasonNumber"] == 1

    # Only unplayable/ignored episodes still have saved progress. The next playable
    # episode has not been started, so the catalog must not advertise a timestamp.
    for number in (3, 7):
        set_episode_completed(db_path, episode_ids[number], True)
    series = get_library_series_list(db_path)[0]
    assert series["currentTimeSeconds"] == 0
    assert series["resumeEpisode"] is None
    detail = get_library_series_detail(db_path, series_id)["episodes"]
    next_episode = next(
        episode for episode in detail
        if not episode["isIgnored"] and episode["hasVideo"] and not episode["completed"]
    )
    assert next_episode["episodeNumber"] == 5
    assert next_episode["currentTimeSeconds"] == 0




def test_library_series_detail_marks_partial_when_subtitle_is_missing(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    init_library_db(db_path)
    series_id, *_ = seed_series_with_episode(db_path, media_root, with_subtitle=False)

    detail = get_library_series_detail(db_path, series_id)

    assert detail["series"]["linkStatus"] == "partial"
    assert detail["episodes"][0]["hasVideo"] is True
    assert detail["episodes"][0]["hasSubtitle"] is False
    assert detail["episodes"][0]["linkStatus"] == "partial"


def test_delete_library_series_removes_db_rows_but_keeps_media_files(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    init_library_db(db_path)
    series_id, episode_id, video_path, subtitle_path = seed_series_with_episode(db_path, media_root)
    save_episode_progress(db_path, episode_id, 30, 120, 30, True)

    result = delete_library_series(db_path, series_id)

    assert result["found"] is True
    assert result["episodesDeleted"] == 1
    assert result["filesDeleted"] == 2
    assert video_path.exists()
    assert subtitle_path.exists()
    with get_db(db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM series").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM library_files").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM watch_progress").fetchone()[0] == 0


def test_relink_library_series_files_restores_missing_video_path(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    init_library_db(db_path)
    series_id, _, old_video_path, _ = seed_series_with_episode(db_path, media_root, with_subtitle=False)
    new_base = tmp_path / "new-media" / "Show"
    new_video_path = new_base / old_video_path.name
    new_base.mkdir(parents=True)
    old_video_path.replace(new_video_path)

    result = relink_library_series_files(db_path, series_id, new_base, media_root)

    assert result["found"] is True
    assert len(result["relinked"]) == 1
    assert result["unresolved"] == []
    with get_db(db_path) as conn:
        row = conn.execute("SELECT path, file_exists FROM library_files WHERE file_type = 'video'").fetchone()
    repeated = relink_library_series_files(db_path, series_id, new_base, media_root)
    assert repeated["checked"] == 0 and not repeated["relinked"]
    assert row["path"] == str(new_video_path.resolve())
    assert row["file_exists"] == 1


def test_set_episode_completed_can_toggle_completion(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    init_library_db(db_path)
    _, episode_id, *_ = seed_series_with_episode(db_path, media_root, with_subtitle=False)

    completed = set_episode_completed(db_path, episode_id, True)
    not_completed = set_episode_completed(db_path, episode_id, False)

    assert completed["progress"]["completed"] == 1
    assert not_completed["progress"]["completed"] == 0


def test_episode_playback_checks_only_files_for_requested_episode(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    init_library_db(db_path)
    _, episode_id, *_ = seed_series_with_episode(db_path, media_root, with_subtitle=False)

    with get_db(db_path) as conn:
        other_episode_id = conn.execute(
            "INSERT INTO episodes(series_id, normalized_key, title) SELECT series_id, ?, ? FROM episodes WHERE id = ?",
            ("show|s1|e2", "Episode 02", episode_id),
        ).lastrowid
        other_file_id = conn.execute(
            """
            INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists, is_primary)
            SELECT series_id, ?, 'video', ?, 'Show/Show - 02.mkv', 1, 1
            FROM episodes
            WHERE id = ?
            """,
            (other_episode_id, str(media_root / "Show" / "Show - 02.mkv"), other_episode_id),
        ).lastrowid

    result = get_episode_playback(db_path, episode_id)

    assert result["found"] is True
    assert result["playback"]["episodeId"] == episode_id
    with get_db(db_path) as conn:
        unrelated_file = conn.execute(
            "SELECT file_exists FROM library_files WHERE id = ?",
            (other_file_id,),
        ).fetchone()
    assert unrelated_file["file_exists"] == 1
