"""Read-only queue preview for the installed AnkiConnect API."""
from backend.services import anki_client
from backend.services.anki_highlight_store import read_anki_highlight_settings
from backend.services.anki_readings import note_reading
from backend.services.anki_word_sync_service import _fetch_cards_info
from backend.services.vocabulary_preparation import collect_preparation
from backend.services.vocabulary_report_service import VocabularyReportError
from backend.text_processing import normalize_key


def preview_reposition(settings, series_id, payload):
    report = collect_preparation(settings, series_id, payload)
    if report["revision"] != payload.get("revision") or report["stale"]:
        raise VocabularyReportError("Report is stale; refresh before preview")
    config = read_anki_highlight_settings(settings)
    url, decks, fields = (config.get(key) for key in ("ankiUrl", "decks", "wordFields"))
    if not url or not decks or not fields:
        raise VocabularyReportError("Configure Anki highlight settings first")
    capability = anki_client.request(url, "apiReflect", {"scopes": ["actions"], "actions": ["repositionNewCards"]})
    available = "repositionNewCards" in (capability or {}).get("actions", [])
    selected = list(dict.fromkeys(payload.get("selected", [])))
    rows = {row["id"]: row for row in report["rows"]}
    query = f"({anki_client.build_deck_query(decks)}) is:new -is:suspended -is:buried -deck:filtered"
    eligible_ids = set(anki_client.request(url, "findCards", {"query": query}) or [])
    note_ids = anki_client.request(url, "findNotes", {"query": query}) or []
    selected_keys = {rows[identity]["key"] for identity in selected if identity in rows}
    matching_ids = set()
    for batch in anki_client.chunked(note_ids, 250):
        notes = anki_client.request(url, "notesInfo", {"notes": batch}) or []
        for note in notes:
            keys = anki_client.extract_words_from_note(note, fields, normalize_key)
            if selected_keys.intersection(keys):
                matching_ids.update(eligible_ids.intersection(anki_client.note_card_ids(note)))
    cards = []
    for batch in anki_client.chunked(sorted(matching_ids), 250):
        cards.extend(_fetch_cards_info(url, batch))
    by_word = {}
    for card in cards:
        deck = card.get("deckName", "")
        if card.get("type") != 0 or card.get("queue") != 0 or card.get("reps") != 0:
            continue
        if not any(deck == name or deck.startswith(name + "::") for name in decks):
            continue
        for key in anki_client.extract_words_from_note(card, fields, normalize_key):
            by_word.setdefault(key, []).append(card)
    result, skipped, seen = [], [], set()
    for identity in selected:
        row = rows.get(identity)
        candidates = by_word.get(row["key"], []) if row else []
        if row and row["reading"]:
            candidates = [card for card in candidates if note_reading(card.get("fields")) == row["reading"]]
        if (not row or len({card.get("note") for card in candidates}) != 1
                or (row.get("noteId") and candidates[0].get("note") != row["noteId"])):
            skipped.append(identity)
            continue
        for card in sorted(candidates, key=lambda item: (item.get("due", 0), item["cardId"])):
            if card["cardId"] not in seen:
                seen.add(card["cardId"])
                result.append({"cardId": card["cardId"], "noteId": card["note"], "deck": card["deckName"],
                               "due": card.get("due"), "word": row["word"]})
    # The installed API does not expose a documented Reposition action. A future adapter must
    # establish its argument contract and queue behavior before the application can enable it.
    return {"ok": True, "cards": result, "skipped": skipped, "available": available, "canApply": False,
            "reason": "This AnkiConnect version does not expose Reposition." if not available else
                      "The Reposition action has no verified scheduling contract in Bunmine."}
