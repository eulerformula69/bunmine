from copy import deepcopy
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from threading import Thread
from time import monotonic, sleep

from backend.services import vocabulary_context as context
import pytest

from backend.services import vocabulary_preparation as service
from backend.services import vocabulary_preparation_queue as queue
from backend.services.anki_highlight_store import write_anki_highlight_settings
from backend.services.anki_readings import vocabulary_index
from backend.services.japanese_analysis_service import analysis_units
from backend.services.vocabulary_report_service import VocabularyReportError


def cue(text, episode=1, start=1):
    return {"episodeId": episode, "episode": str(episode), "start": start, "sentence": text,
            "tokens": analysis_units(text)}


def test_new_report_reuses_highlight_identity_and_lexical_exclusions():
    words = {"人気": {"status": "mature", "readingStatuses": {"にんき": "new", "ひとけ": "mature"}},
             "猫": {"status": "new"}, "犬": {"status": "new"}, "気を付ける": {"status": "new"}}
    other = cue("人気")
    other["tokens"][0]["reading"] = "ひとけ"
    cues = [cue("人気、猫、猫、犬"), other, cue("（猫）犬", 2), cue("気を付ける", 2),
            {**cue("猫"), "tokens": []}]
    result = service.preparation_rows(cues, words, *vocabulary_index(words, ["犬"]))
    assert {row["key"]: row["count"] for row in result} == {"猫": 2, "人気": 1, "気を付ける": 1}
    assert next(row for row in result if row["key"] == "人気")["identityReading"] == "にんき"


def test_inflected_variant_reuses_the_card_lemma_reading():
    words = {"誤魔化す": {"status": "new", "fields": {"Reading": "ごまかす"}, "noteId": 123}}
    rows = service.preparation_rows([cue("ごまかした")], words, *vocabulary_index(words, []))
    assert [(row["word"], row["identityReading"], row["noteId"]) for row in rows] == [("誤魔化す", "ごまかす", 123)]


def test_range_revision_and_simulation(temporary_settings, tmp_path, monkeypatch):
    path = tmp_path / "episode.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:02,000\n猫、犬\n", encoding="utf-8")
    files = [{"path": str(path), "episodeId": 8, "episode": "Second"}]
    monkeypatch.setattr(service, "_coverage_sources", lambda *_: ({"title": "Show"}, [4, 8, 2], files))
    snapshot = {"words": {"猫": {"status": "new"}, "犬": {"status": "learning"}}, "updatedAt": "2026-01-01",
                "decks": ["A"], "wordFields": ["Word"]}
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: snapshot)
    monkeypatch.setattr(service, "read_anki_highlight_settings", lambda *_: {"decks": ["A"], "wordFields": ["Word"]})
    original = deepcopy(snapshot)
    scope = {"start": 2, "count": 2}
    report = service.collect_preparation(temporary_settings, 1, scope)
    assert (report["episodeCount"], report["subtitleEpisodeCount"]) == (2, 1)
    assert report["rows"][0]["word"] == "猫"
    payload = {**scope, "revision": report["revision"], "selected": [report["rows"][0]["id"]]}
    result = service.simulate_preparation(temporary_settings, 1, payload)
    assert result["before"]["known"] == 0 and result["after"]["known"] == 1
    assert result["after"]["bins"] == [0, 1, 0, 0, 0, 0]
    assert snapshot == original
    assert service.simulate_preparation(temporary_settings, 1, payload) == result
    snapshot["updatedAt"] = "2026-01-02"
    snapshot["words"]["猫"]["lastCheckedAt"] = snapshot["updatedAt"]
    cached = service.collect_preparation(temporary_settings, 1, scope)
    assert cached["cached"] and cached["updatedAt"] == snapshot["updatedAt"]
    assert cached["revision"] == report["revision"]
    snapshot["words"]["猫"]["status"] = "young"
    with pytest.raises(VocabularyReportError, match="stale"):
        service.simulate_preparation(temporary_settings, 1, payload)


def test_preparation_route_reuses_persistent_report(temporary_settings, tmp_path, monkeypatch):
    from backend.app import create_app
    from backend.routes import vocabulary_report_routes as routes

    path = tmp_path / "episode.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:02,000\n猫\n", encoding="utf-8")
    files = [{"path": str(path), "episodeId": 1, "episode": "One"}]
    monkeypatch.setattr(service, "_coverage_sources", lambda *_: ({"title": "Show"}, [1], files))
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: {
        "words": {"猫": {"status": "new"}}, "updatedAt": "2026-01-01",
        "decks": ["A"], "wordFields": ["Word"],
    })
    monkeypatch.setattr(service, "read_anki_highlight_settings", lambda *_: {
        "decks": ["A"], "wordFields": ["Word"],
    })
    service.collect_preparation(temporary_settings, 1, {})
    monkeypatch.setattr(routes, "start_job", lambda *a, **k: (_ for _ in ()).throw(
        AssertionError("Existing report must not schedule a worker")))
    client = create_app(temporary_settings, initialize=False).test_client()
    started = client.post("/library/series/1/vocabulary-preparation/report", json={})
    assert started.status_code == 202
    job = started.json["job"]
    assert job["status"] == "completed" and job["result"]["cached"] is True
    assert client.get(f"/library/jobs/{job['id']}").json["job"]["result"] == job["result"]


def test_preview_live_cards_and_unsupported_action(temporary_settings, monkeypatch):
    report = {"revision": "r", "stale": False, "rows": [
        {"id": "cat", "key": "猫", "word": "猫", "reading": "ねこ", "noteId": 9},
        {"id": "dog", "key": "犬", "word": "犬", "reading": "いぬ", "noteId": 10},
    ]}
    monkeypatch.setattr(queue, "collect_preparation", lambda *_: report)
    monkeypatch.setattr(queue, "read_anki_highlight_settings", lambda *_: {
        "ankiUrl": "http://test", "decks": ["A"], "wordFields": ["Word"]})
    def card(card_id, word="猫", reading="ねこ", note=9, **changes):
        return {"cardId": card_id, "note": note, "deckName": "A", "type": 0, "queue": 0, "reps": 0,
                "due": card_id, "fields": {"Word": {"value": word}, "Reading": {"value": reading}}, **changes}
    cards = [card(1), card(2, queue=-1), card(3, type=2), card(4, reading="びょう"),
             {**card(5), "deckName": "Other"}, card(6, word="犬", reading="いぬ", note=11)]
    calls = []
    def request(url, action, params):
        calls.append(action)
        if action == "apiReflect":
            return {"actions": []}
        if action == "findCards":
            assert "-deck:filtered" in params["query"]
            return [item["cardId"] for item in cards]
        if action == "findNotes":
            return [9, 11]
        if action == "notesInfo":
            return [{"fields": item["fields"], "cards": [item["cardId"]]} for item in cards]
        raise AssertionError(action)
    monkeypatch.setattr(queue.anki_client, "request", request)
    monkeypatch.setattr(queue, "_fetch_cards_info", lambda *_: cards)
    payload = {"revision": "r", "selected": ["cat", "cat", "dog"]}
    result = queue.preview_reposition(temporary_settings, 1, payload)
    assert [item["cardId"] for item in result["cards"]] == [1]
    assert result["skipped"] == ["dog"] and not result["canApply"]
    assert calls == ["apiReflect", "findCards", "findNotes", "notesInfo"]
    assert queue.preview_reposition(temporary_settings, 1, payload) == result


@pytest.mark.parametrize("hostname", ["localhost", "127.0.0.1"])
def test_addon_status_connects_directly_with_proxy_enabled(temporary_settings, monkeypatch, hostname):
    from backend.app import create_app

    class AnkiHandler(BaseHTTPRequestHandler):
        def do_POST(self):
            if self.path != "/":
                # Reject proxy requests by closing the connection without a response.
                self.close_connection = True
                return
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if payload["action"] != "apiReflect" or payload["version"] != 6:
                self.send_error(400)
                return
            response = json.dumps({"error": None, "result": {"actions": [
                "bunmineRepositionPreview", "bunmineRepositionApply",
            ]}}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(response)

    with HTTPServer(("127.0.0.1", 0), AnkiHandler) as server:
        port = server.server_port
        monkeypatch.setenv("http_proxy", f"http://127.0.0.1:{port}")
        monkeypatch.setenv("no_proxy", "")
        write_anki_highlight_settings({"ankiUrl": f"http://{hostname}:{port}"}, temporary_settings)
        thread = Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            client = create_app(temporary_settings, initialize=False).test_client()
            response = client.get("/library/vocabulary-preparation/addon-status")
            assert response.status_code == 200
            assert response.json == {"ok": True, "status": "ready"}
        finally:
            server.shutdown()
            thread.join()


def test_apply_route_requires_preview(temporary_settings):
    from backend.app import create_app
    client = create_app(temporary_settings, initialize=False).test_client()
    response = client.post("/library/series/1/vocabulary-preparation/apply", json={"selected": ["cat"]})
    assert response.status_code == 202
    job_id = response.json["job"]["id"]
    deadline = monotonic() + 5
    while monotonic() < deadline:
        job = client.get(f"/library/jobs/{job_id}").json["job"]
        if job["status"] in ("completed", "failed"):
            break
        sleep(0.01)
    assert job["status"] == "failed"
    assert job["error"] == "Preview is required before Reposition"


def test_series_name_exclusions_invalidate_preparation_and_match_simulation(
    temporary_settings, tmp_path, monkeypatch,
):
    from backend.services.series_names import save_series_names

    path = tmp_path / "episode.srt"
    path.write_text(
        "1\n00:00:01,000 --> 00:00:02,000\n猫、犬\n",
        encoding="utf-8",
    )
    files = [{"path": str(path), "episodeId": 1, "episode": "One"}]
    monkeypatch.setattr(service, "_coverage_sources", lambda *_: ({"title": "Show"}, [1], files))
    snapshot = {
        "words": {"猫": {"status": "new"}, "犬": {"status": "new"}},
        "updatedAt": "2026-01-01",
        "decks": ["A"],
        "wordFields": ["Word"],
    }
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: snapshot)
    monkeypatch.setattr(
        service, "read_anki_highlight_settings", lambda *_: {"decks": ["A"], "wordFields": ["Word"]}
    )

    initial = service.collect_preparation(temporary_settings, 1, {})
    assert {row["key"] for row in initial["rows"]} == {"猫", "犬"}
    save_series_names(temporary_settings, 1, ["犬"])

    updated = service.collect_preparation(temporary_settings, 1, {})
    assert updated["revision"] != initial["revision"]
    assert {row["key"] for row in updated["rows"]} == {"猫"}
    assert updated["cached"] is False
    assert service.preparation_revision(temporary_settings, 1, {})["revision"] == updated["revision"]

    with pytest.raises(VocabularyReportError, match="stale"):
        service.simulate_preparation(temporary_settings, 1, {
            "revision": initial["revision"], "selected": [initial["rows"][0]["id"]],
        })

    result = service.simulate_preparation(temporary_settings, 1, {
        "revision": updated["revision"], "selected": [updated["rows"][0]["id"]],
    })
    assert result["before"]["total"] == result["after"]["total"] == 1
    assert result["after"]["known"] == 1


def test_series_names_route_stays_available_after_moving_to_library(temporary_settings):
    from backend.app import create_app
    from backend.repositories.connection import get_db

    temporary_settings.library_db_path.parent.mkdir(parents=True, exist_ok=True)
    with get_db(temporary_settings.library_db_path) as conn:
        conn.execute("CREATE TABLE series (id INTEGER PRIMARY KEY, title TEXT)")
        conn.execute("INSERT INTO series VALUES (1, 'Show')")

    client = create_app(temporary_settings, initialize=False).test_client()
    path = "/library/series/1/names"
    assert client.get(path).json["names"] == []
    added = client.post(path, json={"name": "猫"})
    assert added.status_code == 200 and added.json["names"] == ["猫"]
    saved = client.put(path, json={"names": ["犬"]})
    assert saved.status_code == 200 and saved.json["names"] == ["犬"]
    assert client.get(path).json["names"] == ["犬"]
    assert client.get("/library/series/999/names").status_code == 404
    assert client.put(path, json={"names": "not a list"}).status_code == 400
