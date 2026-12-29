from collections import OrderedDict
from copy import deepcopy

import pytest

from backend.app import create_app
from backend.repositories.connection import get_db
from backend.repositories.library_repository import init_library_db
from backend.services import anki_client
from backend.services import mining_recommendations as recommendations
from backend.services import mining_simulation as forecast
from backend.services import vocabulary_context as context
from backend.services import vocabulary_preparation as preparation
from backend.services import vocabulary_preparation_queue as queue
from backend.services import vocabulary_report_service as coverage
from backend.services.subtitle_analysis import VocabularyReportError


@pytest.fixture
def episode_scope(temporary_settings, tmp_path, monkeypatch):
    settings = temporary_settings
    init_library_db(settings.library_db_path)
    rows = [
        # Insert out of display order, with duplicate displayed numbers across seasons.
        (203, 1, 2, 3, "Second season", False, "犬"),
        (140, 1, 1, None, "Special", False, "鳥"),
        (105, 1, 1, 5, "No Japanese text track", False, None),
        (104, 1, 1, 4, "Ignored", True, "魚"),
        (103, 1, 1, 3, "First season", False, "猫"),
        (101, 1, 1, 1, "First episode", False, "牛"),
        (303, 2, 1, 3, "Different title", False, "馬"),
    ]
    with get_db(settings.library_db_path) as db:
        db.executemany("INSERT INTO series(id, title, normalized_title) VALUES (?, ?, ?)",
                       [(1, "Test title", "test"), (2, "Other title", "other")])
        for episode_id, series_id, season, number, title, ignored, word in rows:
            db.execute(
                """INSERT INTO episodes(id, series_id, normalized_key, season_number, episode_number, title, is_ignored)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (episode_id, series_id, f"ep-{episode_id}", season, number, title, ignored),
            )
            if word is not None:
                subtitle = tmp_path / f"{episode_id}.srt"
                subtitle.write_text(f"1\n00:00:01,000 --> 00:00:02,000\n{word}\n", encoding="utf-8")
                db.execute(
                    """INSERT INTO library_files(series_id, episode_id, file_type, path, relative_path, file_exists)
                       VALUES (?, ?, 'subtitle', ?, ?, 1)""",
                    (series_id, episode_id, str(subtitle), subtitle.name),
                )

    snapshot = {
        "words": {word: {"status": "new"} for word in ("猫", "犬", "鳥", "魚", "牛", "馬")},
        "updatedAt": "2026-01-01", "decks": ["A"], "wordFields": ["Word"],
    }
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: snapshot)
    monkeypatch.setattr(preparation, "read_anki_highlight_settings", lambda *_: {
        "decks": ["A"], "wordFields": ["Word"],
    })

    def forbid_anki(*_args, **_kwargs):
        pytest.fail("The scope reports and forecasts must not call Anki")

    monkeypatch.setattr(anki_client, "request", forbid_anki)
    return settings, snapshot


def test_tools_use_real_episode_ids_and_keep_missing_text_in_scope(episode_scope):
    settings, snapshot = episode_scope
    unchanged = deepcopy(snapshot)
    requested = [203, 105, 103]
    expected = [103, 105, 203]
    scope = {"episodeIds": requested}
    report = preparation.collect_preparation(settings, 1, scope)
    assert report["episodeIds"] == expected
    assert (report["subtitleEpisodeCount"], report["episodeCount"]) == (2, 3)
    assert {row["firstEpisodeId"] for row in report["rows"]} == {103, 203}
    row = next(row for row in report["rows"] if row["firstEpisodeId"] == 103)
    payload = {**scope, "revision": report["revision"], "selected": [row["id"]]}
    deck_result = preparation.simulate_preparation(settings, 1, payload)
    assert deck_result["episodeIds"] == expected
    assert (deck_result["before"]["total"], deck_result["after"]["known"]) == (2, 1)

    rec = recommendations.collect_recommendations(settings, 1, episode_ids=requested)
    mined = forecast.simulate_mining(settings, 1, scope)
    for result in (rec, mined):
        assert result["episodeIds"] == expected
        assert (result["subtitleEpisodeCount"], result["episodeCount"]) == (2, 3)
    assert mined["before"]["total"] == 2

    # Legacy start/count historically use a different order with unnumbered specials.
    legacy = preparation.collect_preparation(settings, 1, {"start": 1, "count": 1})
    assert {row["firstEpisodeId"] for row in legacy["rows"]} == {140}
    explicit = preparation.collect_preparation(settings, 1, {"episodeIds": [101]})
    assert {row["firstEpisodeId"] for row in explicit["rows"]} == {101}
    assert legacy["revision"] != explicit["revision"]
    assert snapshot == unchanged

    client = create_app(settings, initialize=False).test_client()
    revision = client.get("/library/series/1/vocabulary-preparation/revision", query_string=[
        ("episodeIds", value) for value in requested
    ])
    assert revision.status_code == 200 and revision.json["revision"] == report["revision"]

    snapshot["words"]["猫"]["status"] = "young"
    with pytest.raises(VocabularyReportError, match="stale"):
        preparation.simulate_preparation(settings, 1, payload)


@pytest.mark.parametrize("episode_ids", [[], [104], [303], [999], [103, 303], [103, 103], [True], [0], ["103"]])
def test_tools_reject_empty_ignored_foreign_stale_or_partial_scopes(episode_scope, episode_ids):
    settings, _ = episode_scope
    with pytest.raises(VocabularyReportError):
        preparation.collect_preparation(settings, 1, {"episodeIds": episode_ids})
    with pytest.raises(VocabularyReportError):
        recommendations.collect_recommendations(settings, 1, episode_ids=episode_ids)
    with pytest.raises(VocabularyReportError):
        forecast.simulate_mining(settings, 1, {"episodeIds": episode_ids})


def test_modern_scope_never_falls_back_to_all_when_malformed(episode_scope):
    settings, _ = episode_scope
    for payload in ({"episodeIds": None}, {"episodeIds": []}, {"episodeIds": [103], "start": 1, "count": 0}):
        with pytest.raises(VocabularyReportError):
            preparation.collect_preparation(settings, 1, payload)
    client = create_app(settings, initialize=False).test_client()
    for scope in (None, [], [True], [103, 103]):
        invalid = client.post("/library/series/1/mining-recommendations", json={"episodeIds": scope})
        assert invalid.status_code == 400


def test_reposition_revalidates_saved_exact_scope_without_live_anki(temporary_settings, monkeypatch):
    settings = temporary_settings
    queued = {"revision": "current", "due": 17}
    reports = []
    calls = []

    def collect(_settings, series_id, payload):
        reports.append((series_id, payload.get("episodeIds")))
        return {
            "revision": queued["revision"], "stale": False, "episodeIds": sorted(payload.get("episodeIds", [])),
            "rows": [{"id": "cat", "key": "猫", "word": "猫", "reading": "", "noteId": 9}],
        }

    def card():
        return {"cardId": 1, "note": 9, "deckName": "A", "queue": 0, "type": 0,
                "reps": 0, "due": queued["due"], "fields": {"Word": {"value": "猫"}}}

    def request(url, action, _params):
        assert url == "http://anki-stub.invalid"
        calls.append(action)
        if action == "apiReflect":
            return {"actions": [queue.PREVIEW_ACTION, queue.APPLY_ACTION]}
        if action == "findCards":
            return [1]
        if action == "findNotes":
            return [9]
        if action == "notesInfo":
            return [{"fields": card()["fields"], "cards": [1]}]
        if action == queue.PREVIEW_ACTION:
            return {"alreadyPositioned": False, "token": "test-token", "cards": [{"cardId": 1, "targetDue": 8}]}
        assert action == queue.APPLY_ACTION
        queued["due"] = 8

    monkeypatch.setattr(queue, "collect_preparation", collect)
    monkeypatch.setattr(queue, "read_anki_highlight_settings", lambda *_: {
        "ankiUrl": "http://anki-stub.invalid", "decks": ["A"], "wordFields": ["Word"],
    })
    monkeypatch.setattr(anki_client, "request", request)
    monkeypatch.setattr(queue, "_fetch_cards_info", lambda *_: [card()])
    monkeypatch.setattr(queue, "_apply_results", OrderedDict())
    payload = {"episodeIds": [103, 105], "revision": "current", "selected": ["cat"]}
    preview = queue.preview_reposition(settings, 1, payload)
    assert preview["scope"] == {"episodeIds": [103, 105]}
    assert queue.APPLY_ACTION not in calls
    monkeypatch.setattr(queue, "get_job", lambda *_: {
        "kind": "vocabulary-preparation-preview", "status": "completed", "result": preview,
    })
    with pytest.raises(VocabularyReportError):
        queue.apply_reposition(settings, 2, {"previewJobId": "fixture"})
    queued["revision"] = "changed"
    with pytest.raises(VocabularyReportError, match="stale"):
        queue.apply_reposition(settings, 1, {"previewJobId": "fixture"})
    assert queue.APPLY_ACTION not in calls

    queued["revision"] = "current"
    assert queue.apply_reposition(settings, 1, {"previewJobId": "fixture"})["status"] == "applied"
    assert reports == [(1, [103, 105])] * 3
    assert calls.count(queue.APPLY_ACTION) == 1


@pytest.mark.parametrize("ids", [[103], [101, 103, 105, 140, 203]])
def test_tools_cold_and_warm_agree(episode_scope, monkeypatch, ids):
    settings, snapshot = episode_scope
    payload = {"episodeIds": ids}
    cold_coverage = coverage.collect_coverage_cues(settings, 1)
    cold_preparation = preparation.collect_preparation(settings, 1, payload)
    cold_recommendations = recommendations.collect_recommendations(settings, 1, episode_ids=ids)
    assert cold_coverage["analyzedEpisodeCount"] == 4
    assert cold_preparation["episodeIds"] == cold_recommendations["episodeIds"] == ids
    assert cold_preparation["subtitleEpisodeCount"] == cold_recommendations["subtitleEpisodeCount"] == len(ids) - (105 in ids)

    def unexpected_cues(*_args):
        pytest.fail("A warm report or filter edit must not read subtitles again")

    monkeypatch.setattr(context.VocabularyContext, "cues", unexpected_cues)
    snapshot["updatedAt"] = "2026-01-02"
    warm_coverage = coverage.cached_coverage_result(settings, 1)
    warm_preparation = preparation.cached_preparation_result(settings, 1, payload)
    warm_recommendations = recommendations.collect_recommendations(settings, 1, episode_ids=ids, max_unknown=1)
    assert warm_coverage["snapshotUpdatedAt"] == "2026-01-02"
    assert warm_coverage["sourceTracks"] == cold_coverage["sourceTracks"]
    assert warm_preparation["rows"] == cold_preparation["rows"]
    for cold, warm in ((cold_coverage, warm_coverage), (cold_preparation, warm_preparation),
                       (cold_recommendations, warm_recommendations)):
        assert warm["cached"] and warm["revision"] == cold["revision"]
