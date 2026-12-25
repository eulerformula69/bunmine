import gzip
import json
import sqlite3

import pytest

from backend.app import create_app
from backend.services import anki_highlight_store as store, anki_word_sync_service as sync


def test_recover_archive_failure_and_serve_both_views(temporary_settings):
    path = store.known_anki_words_path(temporary_settings)
    original = path.with_suffix(".json")
    fields = {"Reading": {"value": "ねこ"}, "Sentence": {"value": "猫がいる。"}}
    payload = {"words": {"猫": {"status": "new", "fields": fields, "cardIds": [3]}}}
    raw = json.dumps(payload, ensure_ascii=False).encode()
    original.write_bytes(raw)
    backups = temporary_settings.data_dir / "backups"
    backups.touch()
    with pytest.raises(OSError):
        store.ensure_anki_highlight_files(temporary_settings)
    assert original.read_bytes() == raw
    backups.unlink()
    for _ in range(2):
        store.ensure_anki_highlight_files(temporary_settings)
    assert not original.exists()
    backup, = backups.glob("*.json.gz")
    assert gzip.decompress(backup.read_bytes()) == raw
    client = create_app(temporary_settings, initialize=False).test_client()
    full = client.get("/known-anki-words").json
    assert full["source"] == "known-anki-words.sqlite3"
    assert full["data"]["words"]["猫"]["fields"] == fields
    assert client.get("/known-anki-words?view=player").json["data"]["words"] == {
        "猫": {"status": "new", "readingStatuses": {"ねこ": "new"}}
    }
    assert store.read_analysis_snapshot(temporary_settings)["words"]["猫"]["cardIds"] == [3]
    assert not original.exists()


def test_failed_replace_and_repeated_note_updates(temporary_settings, monkeypatch):
    initial = store.write_known_anki_data({"words": {"猫": {"status": "new"}}}, temporary_settings)
    with pytest.raises(TypeError):
        store.write_known_anki_data({"words": {"鳥": {"status": "new"}, "犬": {"fields": {object()}}}},
                                    temporary_settings)
    assert store.read_known_anki_data(temporary_settings) == initial

    def request(url, action, params):
        if action == "apiReflect":
            return {"actions": ["bunmineVocabularySnapshot"]}
        assert action == "bunmineVocabularySnapshot"
        return {"version": 1, "models": {"9": ["Word", "Sentence"]},
                "notes": [[2, 9, ["犬", "犬がいる。"], [[3, "A", 2, 2, 25]]]]}

    monkeypatch.setattr(sync, "_anki_request", request)
    client = create_app(temporary_settings, initialize=False).test_client()
    for _ in range(2):
        result = client.post("/known-anki-words/refresh-note", json={"ankiUrl": "http://anki.test", "noteId": 2})
        assert result.json["count"] == 2
    words = store.read_known_anki_data(temporary_settings)["words"]
    assert words["猫"] == initial["words"]["猫"]
    assert words["犬"]["fields"]["Sentence"]["value"] == "犬がいる。"
    assert words["犬"]["status"] == "mature"
    assert not store.known_anki_words_path(temporary_settings).with_suffix(".json").exists()


def test_future_database_is_not_replaced(temporary_settings):
    path = store.known_anki_words_path(temporary_settings)
    db = sqlite3.connect(path)
    db.execute("PRAGMA user_version=999")
    db.close()
    original = path.read_bytes()
    with pytest.raises(ValueError):
        store.write_known_anki_data({"words": {}}, temporary_settings)
    assert path.read_bytes() == original


def test_full_refresh_preserves_unchanged_rows_and_removes_deleted_cards(temporary_settings):
    from backend.services.anki_snapshot import RefreshNote
    from backend.repositories.anki_analysis_store import connection

    path = store.known_anki_words_path(temporary_settings)
    notes = {"1": RefreshNote(["猫"], [2], cards={2: ("A", "new")})}
    original = {"words": {"猫": {"status": "new", "fields": {"Sentence": "猫だ"}}}}
    store.write_known_anki_data(original, temporary_settings, notes=notes)
    before = path.read_bytes()
    store.write_known_anki_data(original, temporary_settings, notes=notes)
    assert path.read_bytes() == before
    notes["1"].cards[2] = ("B", "young")
    changed = {"words": {"猫": {"status": "young", "fields": {"Sentence": "猫が来た"}}}}
    store.write_known_anki_data(changed, temporary_settings, notes=notes)
    assert store.read_known_anki_data(temporary_settings)["words"] == changed["words"]
    with connection(path) as db:
        assert db.execute("SELECT deck, status FROM cards").fetchall() == [("B", "young")]
    store.write_known_anki_data({"words": {}}, temporary_settings, notes={})
    with connection(path) as db:
        assert not db.execute("SELECT * FROM cards").fetchall()
        assert not db.execute("SELECT * FROM notes").fetchall()
    assert not store.read_known_anki_data(temporary_settings)["words"]


def test_analysis_snapshots_do_not_share_mutable_card_data(temporary_settings):
    entry = {"status": "new", "cardIds": [3], "readingStatuses": {"ねこ": "new"}}
    store.write_known_anki_data({"words": {"猫": entry}}, temporary_settings)
    snapshot = store.read_analysis_snapshot(temporary_settings)["words"]["猫"]
    snapshot["cardIds"].append(42)
    snapshot["readingStatuses"]["ねこ"] = "mature"
    fresh = store.read_analysis_snapshot(temporary_settings)["words"]["猫"]
    assert fresh["cardIds"] == [3]
    assert fresh["readingStatuses"] == {"ねこ": "new"}
