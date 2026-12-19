"""Run against an isolated Anki Desktop profile on port 18765 only."""
from pathlib import Path
import sys
import time
from unittest.mock import patch
from uuid import uuid4

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from backend.services import anki_client, vocabulary_preparation_queue as queue
from backend.services.vocabulary_report_service import VocabularyReportError

URL = "http://127.0.0.1:18765"


def call(action, **params):
    return anki_client.request(URL, action, params)


def cards(ids):
    return {card["cardId"]: card for card in call("cardsInfo", cards=ids)}


def main():
    assert all(name == "Default" or name.startswith("Bunmine Test ") for name in call("deckNames")), "Use an isolated profile"
    suffix = uuid4().hex[:8]
    deck, other = f"Bunmine Test {suffix}", f"Bunmine Test Other {suffix}"
    for name in (deck, other):
        call("createDeck", deck=name)
    words = ["sentinel", "another", "cat", "dog", "bird", "suspended"]
    notes = call("addNotes", notes=[{
        "deckName": other if index < 2 else deck, "modelName": "Basic",
        "fields": {"Front": word + suffix, "Back": "test"}, "tags": ["bunmine_reposition_test"],
    } for index, word in enumerate(words)])
    assert all(notes) and len(notes) == len(words)
    ids = [call("findCards", query=f"nid:{note}")[0] for note in notes]
    call("suspend", cards=[ids[-1]])
    before = cards(ids)
    history = call("getReviewsOfCards", cards=ids)
    report = {"revision": "test", "stale": False, "rows": [
        {"id": word, "word": word + suffix, "key": word + suffix, "reading": "", "noteId": note}
        for word, note in zip(words, notes)
    ]}
    settings = {"ankiUrl": URL, "decks": [deck], "wordFields": ["Front"]}
    payload = {"revision": "test", "selected": ["bird", "cat", "bird", "suspended"]}
    with patch.object(queue, "collect_preparation", return_value=report), patch.object(queue, "read_anki_highlight_settings", return_value=settings):
        preview = queue.preview_reposition(None, 1, payload)
        assert preview["canApply"] and preview["skipped"] == ["suspended"]
        assert [card["cardId"] for card in preview["cards"]] == [ids[4], ids[2]]
        assert [card["targetDue"] for card in preview["cards"]] == [0, 1]
        assert cards(ids) == before
        # A change in the selected cards after preview must invalidate confirmation.
        call("suspend", cards=[ids[4]])
        with patch.object(queue, "get_job", return_value={"kind": "vocabulary-preparation-preview", "status": "completed", "result": preview}):
            try:
                queue.apply_reposition(None, 1, {"previewJobId": suffix + "stale"})
            except VocabularyReportError:
                pass
            else:
                raise AssertionError("Stale preview accepted")
        assert cards(ids)[ids[2]]["due"] == before[ids[2]]["due"]
        call("unsuspend", cards=[ids[4]])
        preview = queue.preview_reposition(None, 1, payload)
        with patch.object(queue, "get_job", return_value={"kind": "vocabulary-preparation-preview", "status": "completed", "result": preview}):
            result = queue.apply_reposition(None, 1, {"previewJobId": suffix})
            assert result["status"] == "applied" and result["verified"] == 2, result
            assert queue.apply_reposition(None, 1, {"previewJobId": suffix}) == result
    after = cards(ids)
    assert [after[cid]["due"] for cid in (ids[4], ids[2])] == [0, 1]
    for cid in ids:
        for field in ("type", "queue", "interval", "factor", "reps", "lapses", "left"):
            assert after[cid][field] == before[cid][field], (cid, field)
        if cid not in (ids[4], ids[2]):
            assert after[cid]["due"] == before[cid]["due"]
    assert call("getReviewsOfCards", cards=ids) == history
    print("Preview, stale rejection, confirmation, retry, and unchanged history/other cards: passed", flush=True)
    config = call("getDeckConfig", deck=deck)
    config["new"]["perDay"] = 2
    config["new"]["bury"] = False
    config["newGatherPriority"] = 1
    config["newSortOrder"] = 1
    assert call("saveDeckConfig", config=config)
    assert call("guiDeckReview", name=deck)
    for expected in (ids[4], ids[2]):
        for _ in range(50):
            try:
                card = call("guiCurrentCard")
                break
            except RuntimeError:
                time.sleep(.1)
        else:
            raise AssertionError("Reviewer did not start")
        assert card["cardId"] == expected, card["cardId"]
        assert call("guiShowAnswer")
        assert call("guiAnswerCard", ease=4)
        time.sleep(.3)
    assert call("getDeckStats", decks=[deck])[str(call("deckNamesAndIds")[deck])]["new_count"] == 0
    print("Actual reviewer order and daily New limit (2): passed", flush=True)


if __name__ == "__main__":
    main()
