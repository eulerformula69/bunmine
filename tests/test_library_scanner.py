import sqlite3
from pathlib import Path

from backend.repositories.library_repository import init_library_db
from backend.library_scanner import detect_episode, infer_series_title, scan_library


def test_scan_library_links_video_and_subtitle(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    series_dir = media_root / "Example Show"
    series_dir.mkdir(parents=True)
    (series_dir / "Example Show - 01.mkv").write_bytes(b"video")
    (series_dir / "Example Show - 01.srt").write_text("1\n00:00:00,000 --> 00:00:01,000\ntext\n", encoding="utf-8")

    init_library_db(db_path)
    result = scan_library(db_path, media_root, {".mkv"}, {".srt"})

    assert result["ok"] is True
    assert result["filesFound"] == 2
    assert result["seriesTouched"] == 1
    assert result["episodesTouched"] == 1
    assert result["videoFiles"] == 1
    assert result["subtitleFiles"] == 1

    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM series").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM library_files").fetchone()[0] == 2


def test_scan_library_marks_missing_files_on_rescan(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    series_dir = media_root / "Example Show"
    series_dir.mkdir(parents=True)
    video_path = series_dir / "Example Show - 01.mkv"
    video_path.write_bytes(b"video")

    init_library_db(db_path)
    scan_library(db_path, media_root, {".mkv"}, {".srt"})
    video_path.unlink()
    result = scan_library(db_path, media_root, {".mkv"}, {".srt"})

    assert result["ok"] is True
    assert result["missingFilesMarked"] == 1

    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT file_exists FROM library_files").fetchone()[0] == 0


def test_scan_library_skips_folders_with_ignore_marker(tmp_path):
    from backend.repositories.library_repository import get_library_series_list

    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    archive = media_root / "Archive Show"
    season = archive / "Season 1"
    visible = media_root / "Visible Show"
    season.mkdir(parents=True)
    visible.mkdir()
    marker = archive / ".bunmineignore"
    marker.touch()
    (archive / "Archive Show - 01.mkv").touch()
    (season / "Archive Show - 02.mkv").touch()
    (season / "Archive Show - 02.srt").touch()
    (visible / "Visible Show - 01.mkv").touch()

    init_library_db(db_path)
    for _ in range(2):
        assert scan_library(db_path, media_root, {".mkv"}, {".srt"})["filesFound"] == 1
    assert scan_library(db_path, archive, {".mkv"}, {".srt"}, library_root=media_root)["filesFound"] == 0
    assert [series["title"] for series in get_library_series_list(db_path)] == ["Visible Show"]

    marker.unlink()
    assert scan_library(db_path, media_root, {".mkv"}, {".srt"})["filesFound"] == 4
    marker.touch()
    assert scan_library(db_path, media_root, {".mkv"}, {".srt"})["filesFound"] == 1
    assert {series["title"] for series in get_library_series_list(db_path)} == {"Visible Show", "Archive Show"}


def test_scan_uses_root_ignore_list_for_full_and_selected_folder_scans(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    archive = media_root / "Archive Show" / "Season 1"
    extras = media_root / "Visible Show" / "Bonus Episodes"
    archive.mkdir(parents=True)
    extras.mkdir(parents=True)
    (archive / "Archive Show - 01.mkv").touch()
    (extras / "Visible Show - 02.mkv").touch()
    (extras.parent / "Visible Show - 01.mkv").touch()
    rules = media_root / ".bunmineignore"
    rules.write_text("# Archive folders\n\n/Archive Show/\nVisible Show\\Bonus Episodes\n", encoding="utf-8-sig")

    init_library_db(db_path)
    for _ in range(2):
        result = scan_library(db_path, media_root, {".mkv"}, {".srt"})
        expected = str(Path("Visible Show") / "Visible Show - 01.mkv")
        assert [file["relativePath"] for file in result["sample"]] == [expected]
    assert scan_library(db_path, archive, {".mkv"}, {".srt"}, library_root=media_root)["filesFound"] == 0
    assert scan_library(db_path, extras, {".mkv"}, {".srt"}, library_root=media_root)["filesFound"] == 0

    rules.write_text("", encoding="utf-8")
    assert scan_library(db_path, media_root, {".mkv"}, {".srt"})["filesFound"] == 3


def test_scan_library_is_idempotent(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    series_dir = media_root / "Example Show"
    series_dir.mkdir(parents=True)
    (series_dir / "Example Show S01E02.mkv").write_bytes(b"video")
    (series_dir / "Example Show S01E02.srt").write_text("sub", encoding="utf-8")

    init_library_db(db_path)
    first = scan_library(db_path, media_root, {".mkv"}, {".srt"})
    second = scan_library(db_path, media_root, {".mkv"}, {".srt"})

    assert first["ok"] is True
    assert second["ok"] is True

    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM series").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM episodes").fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM library_files").fetchone()[0] == 2


def test_detect_episode_common_anime_filename_forms(tmp_path):
    assert detect_episode(tmp_path / "Show S02E003.mkv") == (2, 3.0)
    assert detect_episode(tmp_path / "[Group] Show [07v2].mkv") == (None, 7.0)
    assert detect_episode(tmp_path / "Show - Episode 12.ass") == (None, 12.0)
    assert detect_episode(tmp_path / "Show Special.mkv") == (None, None)


def test_infer_series_title_uses_nearest_meaningful_folder(tmp_path):
    media_root = tmp_path / "media"
    episode_path = media_root / "anime" / "Example Show (BDRip)" / "Example Show - 01.mkv"
    episode_path.parent.mkdir(parents=True)
    episode_path.write_bytes(b"video")

    assert infer_series_title(media_root, episode_path) == "Example Show"


def test_scanning_one_folder_preserves_other_existing_files(tmp_path):
    db_path = tmp_path / "library.sqlite3"
    media_root = tmp_path / "media"
    for title in ("Alpha", "Beta"):
        folder = media_root / title
        folder.mkdir(parents=True)
        (folder / f"{title} - 01.mkv").write_bytes(b"video")
    init_library_db(db_path)
    scan_library(db_path, media_root, {".mkv"}, {".srt"})
    scan_library(db_path, media_root / "Alpha", {".mkv"}, {".srt"})
    with sqlite3.connect(db_path) as conn:
        assert conn.execute("SELECT COUNT(*) FROM library_files WHERE file_exists = 1").fetchone()[0] == 2


def test_rescan_detects_removed_subtitles_and_restores_without_duplicates(tmp_path):
    from backend.repositories.library_repository import get_library_series_detail, get_library_series_list

    db_path = tmp_path / 'library.sqlite3'
    media_root = tmp_path / 'media'
    folder = media_root / 'Example Show'
    nested = folder / 'Subs' / 'Japanese'
    nested.mkdir(parents=True)
    (folder / 'Example Show - 01.mkv').write_bytes(b'video')
    subtitles = [folder / 'Example Show - 01.srt', nested / 'Example Show - 01.srt']
    for subtitle in subtitles:
        subtitle.write_text('sub', encoding='utf-8')
    init_library_db(db_path)
    scan_library(db_path, media_root, {'.mkv'}, {'.srt'})
    series_id = get_library_series_list(db_path)[0]['id']
    assert get_library_series_detail(db_path, series_id)['episodes'][0]['hasSubtitle'] is True

    for subtitle in subtitles:
        subtitle.unlink()
    for _ in range(2):
        result = scan_library(db_path, media_root, {'.mkv'}, {'.srt'})
        assert result['missingFilesMarked'] == 2
        episode = get_library_series_detail(db_path, series_id)['episodes'][0]
        assert episode['hasSubtitle'] is False
        assert episode['subtitleFileId'] is None
        assert episode['hasVideo'] is True
        assert get_library_series_list(db_path)[0]['episodesWithSubtitle'] == 0

    nested.rmdir()
    nested.mkdir()
    subtitles[1].write_text('restored', encoding='utf-8')
    for _ in range(2):
        scan_library(db_path, media_root, {'.mkv'}, {'.srt'})
        assert get_library_series_detail(db_path, series_id)['episodes'][0]['hasSubtitle'] is True
    with sqlite3.connect(db_path) as conn:
        assert conn.execute('SELECT COUNT(*) FROM library_files').fetchone()[0] == 3


def test_scan_library_reports_numeric_progress(tmp_path):
    media_root = tmp_path / "library"
    show_dir = media_root / "Test Show"
    show_dir.mkdir(parents=True)
    (show_dir / "ep01.mkv").write_text("video", encoding="utf-8")
    (show_dir / "ep01.srt").write_text("1\n00:00:01,000 --> 00:00:02,000\nhello\n", encoding="utf-8")
    db_path = tmp_path / "library.sqlite3"
    init_library_db(db_path)
    progress_updates = []

    summary = scan_library(
        db_path,
        media_root,
        {".mkv"},
        {".srt"},
        progress_callback=lambda processed, total: progress_updates.append((processed, total)),
    )

    assert summary["filesFound"] == 2
    assert progress_updates[0] == (0, 2)
    assert progress_updates[-1] == (2, 2)
