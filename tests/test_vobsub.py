from flask import Flask

from backend.library_scanner import scan_library
from backend.repositories.library_repository import get_library_series_detail, get_library_series_list, init_library_db
from backend.repositories.playback_repository import get_episode_playback
from backend.routes.library.file_routes import library_file_bp
from backend.routes.library.subtitle_routes import library_subtitle_bp
from backend.routes.library.episode_routes import library_episode_bp


def test_japanese_pair_playback_and_recovery(temporary_settings):
    settings = temporary_settings
    db = settings.library_db_path
    init_library_db(db)
    root = settings.media_library_dir
    show = root / "[BD] Kanon S01"
    folder = show / "Субтитры Jap"
    folder.mkdir(parents=True)
    video = show / "Kanon 2006 S01E01.mkv"
    video.write_bytes(b"movie")
    index = folder / "Kanon 01 [BD] ~overture~.jap.idx"
    index.write_text("# VobSub index file, v7\nid: ja, index: 0")
    data = index.with_suffix(".sub")
    data.write_bytes(b"image")
    (show / "Kanon 01.eng.idx").write_text("# VobSub index file, v7\nid: en, index: 0")
    (show / "Kanon 01.eng.sub").write_bytes(b"other")

    def scan(path):
        result = scan_library(db, path, {".mkv"}, {".ass"}, library_root=root)
        assert result["episodesTouched"] == 1
        series, = get_library_series_list(db)
        episode, = get_library_series_detail(db, series["id"])["episodes"]
        return get_episode_playback(db, episode["id"])["playback"]

    playback = scan(show)
    url = playback["vobSubUrl"]
    assert url and not playback["subtitleUrl"]
    app = Flask(__name__)
    app.config["SETTINGS"] = settings
    app.register_blueprint(library_file_bp)
    client = app.test_client()
    assert client.get(url).data == index.read_bytes()
    assert client.get(url + "?part=sub").data == b"image"
    assert client.get(playback["videoUrl"] + "?part=sub").status_code == 404

    video.with_suffix(".ass").write_bytes(b"text")
    data.unlink()
    assert client.get(url + "?part=sub").status_code == 404
    assert scan(root)["vobSubUrl"] is None
    data.write_bytes(b"restored")
    restored = scan(show)
    assert restored["vobSubUrl"] == url
    assert client.get(restored["subtitleUrl"]).data == b"text"
    assert client.get(url + "?part=sub").data == b"restored"
    assert not restored["preferVobSub"]


def test_select_episode_subtitle(temporary_settings):
    db = temporary_settings.library_db_path
    init_library_db(db)
    root = temporary_settings.media_library_dir
    show = root / "Kanon"
    folder = show / "Subs"
    folder.mkdir(parents=True)
    (show / "Kanon 01.mkv").write_bytes(b"movie")
    (show / "Kanon 01.ass").write_bytes(b"first")
    other = folder / "Kanon 01.ass"
    other.write_bytes(b"second")
    (folder / "Kanon 01.idx").write_text("# VobSub index file, v7\nid: ja, index: 0")
    pair = folder / "Kanon 01.sub"
    pair.write_bytes(b"image")
    (show / "Kanon 02.ass").write_bytes(b"unrelated")
    scan_library(db, root, {".mkv"}, {".ass"})
    series, = get_library_series_list(db)
    episode, unrelated = get_library_series_detail(db, series["id"])["episodes"]
    files = episode["subtitleFiles"]
    assert len(files) == 3
    bitmap = next(f["id"] for f in files if f["filename"].endswith(".idx"))
    text = next(f["id"] for f in files if f["filename"] == str(other.relative_to(root)))
    app = Flask(__name__)
    app.config["SETTINGS"] = temporary_settings
    app.register_blueprint(library_subtitle_bp)
    app.register_blueprint(library_episode_bp)
    app.register_blueprint(library_file_bp)
    client = app.test_client()
    base = f"/library/episodes/{episode['id']}"

    def select(file_id):
        return client.post(base + "/subtitles/select", json={"subtitleFileId": file_id})

    assert select(bitmap).status_code == 200
    assert client.get(base + "/playback").json["preferVobSub"]
    for _ in range(2):
        assert select(text).status_code == 200
    pair.unlink()
    for invalid in [bitmap, unrelated["subtitleFileId"], episode["videoFileId"]]:
        assert select(invalid).status_code == 404
    pair.write_bytes(b"image")
    scan_library(db, root, {".mkv"}, {".ass"})
    playback = client.get(base + "/playback").json
    assert not playback["preferVobSub"]
    assert client.get(playback["subtitleUrl"]).data == b"second"
    assert get_library_series_detail(db, series["id"])["episodes"][0]["subtitleFileId"] == text
    assert select(bitmap).status_code == 200


def test_series_subtitle_selection_is_atomic(temporary_settings):
    db = temporary_settings.library_db_path
    init_library_db(db)
    root = temporary_settings.media_library_dir
    folder = root / "Kanon" / "Rus"
    folder.mkdir(parents=True)
    for n in ("01", "02", "03"):
        (folder.parent / f"Kanon {n}.mkv").write_bytes(b"movie")
        (folder.parent / f"Kanon {n}.ass").write_bytes(b"default")
        (folder / f"Kanon {n}.ass").write_bytes(b"translated")
    scan_library(db, root, {".mkv"}, {".ass"})
    series, = get_library_series_list(db)
    episodes = get_library_series_detail(db, series["id"])["episodes"]
    ids = [next(f["id"] for f in ep["subtitleFiles"] if "Rus" in f["filename"]) for ep in episodes]
    original = [ep["subtitleFileId"] for ep in episodes]
    app = Flask(__name__)
    app.config["SETTINGS"] = temporary_settings
    app.register_blueprint(library_subtitle_bp)
    client = app.test_client()

    def select(files, series_id=series["id"]):
        return client.post(f"/library/series/{series_id}/subtitles/select", json={"subtitleFileIds": files})

    def active():
        return [get_episode_playback(db, ep["id"])["playback"]["subtitleFileId"] for ep in episodes]

    assert select(ids, series["id"] + 1).status_code == 409
    assert select([ids[0], ids[0]]).status_code == 409
    missing = folder / "Kanon 02.ass"
    missing.unlink()
    assert select(ids).status_code == 409
    assert active() == original
    missing.write_bytes(b"translated")
    for _ in range(2):
        assert select(ids[:2]).status_code == 200
        assert active() == [*ids[:2], original[2]]
    assert select(ids).status_code == 200
    assert active() == ids
