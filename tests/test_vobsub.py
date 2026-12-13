from flask import Flask

from backend.library_scanner import scan_library
from backend.repositories.library_repository import get_library_series_detail, get_library_series_list, init_library_db
from backend.repositories.playback_repository import get_episode_playback
from backend.routes.library.file_routes import library_file_bp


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
