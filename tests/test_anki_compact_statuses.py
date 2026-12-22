from backend.services import anki_word_sync_service as sync, anki_snapshot, anki_highlight_store as store
import pytest


def test_compact_review_and_remaining_cards():
    notes = {"1": anki_snapshot.RefreshNote(["a"], [1, 2]), "2": anki_snapshot.RefreshNote(["b"], [3])}
    mapping = {1: notes["1"], 2: notes["1"], 3: notes["2"]}

    def request(url, action, params):
        if action == "findCards":
            return [1] if ">=21" in params["query"] else [2] if params["query"].startswith("is:new") else []
        if action == "getDecks":
            return {"Deck": [1, 2]}
        assert action == "cardsInfo"
        assert params["cards"] == [3]
        return [{"cardId": 3, "queue": -1, "deckName": "Other"}]

    assert anki_snapshot._standard_cards(request, "url", mapping) == "compact-search"
    assert notes["1"].status == "mature"
    assert notes["1"].deck == "Deck"
    assert notes["2"].status == "suspended"


def test_compact_incomplete_mapping_falls_back():
    notes = {"1": anki_snapshot.RefreshNote(["a"], [1])}

    def request(url, action, params):
        if action == "findCards":
            return [1] if ">=21" in params["query"] else []
        if action == "getDecks":
            return {}
        assert action == "cardsInfo"
        return [{"cardId": 1, "type": 0, "queue": 0, "deckName": "Deck"}]

    assert anki_snapshot._standard_cards(request, "url", {1: notes["1"]}) == "cardsInfo"
    assert notes["1"].status == "new"


def test_snapshot_recovers_from_partial_response(temporary_settings, monkeypatch):
    payload = {"ankiUrl": "http://anki.test", "wordFields": ["Word"], "decks": ["A"]}
    rows = [[1, 2, ["猫"], [[10, "A", 2, 2, 21], [11, "B", 0, 0, 0]]],
            [2, 2, ["犬"], [[20, "A", 2, -1, 30]]]]

    def request(url, action, params):
        if action == "findNotes":
            return [1, 2]
        if action == "apiReflect":
            return {"actions": ["bunmineVocabularySnapshot"]}
        assert action == "bunmineVocabularySnapshot"
        return {"version": 1, "models": {"2": ["Word"]}, "notes": rows}

    monkeypatch.setattr(sync, "_anki_request", request)
    for _ in range(2):
        result = sync._refresh_known_anki_words_from_anki(payload, temporary_settings)
        assert result["cardsChecked"] == 3
    snapshot = store.read_analysis_snapshot(temporary_settings)
    assert snapshot["words"]["猫"]["status"] == "mature"
    assert snapshot["words"]["犬"]["status"] == "suspended"
    missing = rows.pop()
    with pytest.raises(ValueError):
        sync._refresh_known_anki_words_from_anki(payload, temporary_settings)
    assert store.read_analysis_snapshot(temporary_settings) == snapshot
    rows.append(missing)
    rows[0][3][0][-1] = 20
    sync._refresh_known_anki_words_from_anki(payload, temporary_settings)
    assert store.read_analysis_snapshot(temporary_settings)["words"]["猫"]["status"] == "young"
