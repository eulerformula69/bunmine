"""Preview and confirm guarded native Reposition through AnkiConnect."""
import hashlib
import json
from collections import OrderedDict
from threading import Lock
from backend.services import anki_client
from backend.services.anki_highlight_store import read_anki_highlight_settings
from backend.services.anki_readings import note_reading
from backend.services.anki_word_sync_service import _fetch_cards_info
from backend.services.vocabulary_preparation import collect_preparation, preparation_request_scope
from backend.services.job_service import get_job
from backend.services.subtitle_analysis import VocabularyReportError
from backend.text_processing import normalize_key


PREVIEW_ACTION = "bunmineRepositionPreview"
APPLY_ACTION = "bunmineRepositionApply"
_apply_lock = Lock()
_apply_results = OrderedDict()


def _fields_hash(card):
    fields = {name: field.get("value", "") for name, field in card.get("fields", {}).items()}
    return hashlib.sha256(json.dumps(fields, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def preview_reposition(settings, series_id, payload):
    report = collect_preparation(settings, series_id, payload)
    if report["revision"] != payload.get("revision") or report["stale"]:
        raise VocabularyReportError("Report is stale; refresh before preview")
    config = read_anki_highlight_settings(settings)
    url, decks, fields = (config.get(key) for key in ("ankiUrl", "decks", "wordFields"))
    if not url or not decks or not fields:
        raise VocabularyReportError("Configure Anki highlight settings first")
    capability = anki_client.request(url, "apiReflect",
                                     {"scopes": ["actions"], "actions": [PREVIEW_ACTION, APPLY_ACTION]})
    available = {PREVIEW_ACTION, APPLY_ACTION} <= set((capability or {}).get("actions", []))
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
                               "due": card.get("due"), "word": row["word"], "fieldsHash": _fields_hash(card)})
    expected = [{key: card[key] for key in ("cardId", "noteId", "deck", "due", "fieldsHash")} for card in result]
    plan = anki_client.request(url, PREVIEW_ACTION, {"expected": expected}) if available and expected else None
    if plan:
        targets = {card["cardId"]: card["targetDue"] for card in plan["cards"]}
        for card in result:
            card["targetDue"] = targets[card["cardId"]]
    scope = {"episodeIds": report["episodeIds"]} if "episodeIds" in payload else preparation_request_scope(payload)
    return {"ok": True, "cards": result, "skipped": skipped, "available": available,
            "canApply": bool(plan and not plan["alreadyPositioned"]), "queuePlan": plan,
            "expected": expected, "seriesId": series_id, "revision": report["revision"],
            "scope": scope, "selected": selected,
            "reason": "" if available else "Install the Bunmine Reposition add-on in Anki and restart Anki."}


def _confirmed_result(url, original, error=None):
    actual = []
    try:
        for batch in anki_client.chunked([card["cardId"] for card in original["cards"]], 250):
            actual.extend(_fetch_cards_info(url, batch))
    except (RuntimeError, ValueError, OSError) as exc:
        return {"ok": True, "status": "unknown", "cards": [], "errorDetail": str(error or exc)}
    by_id = {card.get("cardId"): card for card in actual if card}
    results = []
    for expected in original["cards"]:
        card = by_id.get(expected["cardId"], {})
        matches = (card.get("type") == 0 and card.get("queue") == 0 and card.get("reps") == 0
                   and card.get("note") == expected["noteId"] and card.get("deckName") == expected["deck"]
                   and card.get("due") == expected["targetDue"] and _fields_hash(card) == expected["fieldsHash"])
        results.append({**expected, "actualDue": card.get("due"), "verified": matches})
    verified = sum(card["verified"] for card in results)
    status = "applied" if verified == len(results) else "partial" if verified else "unverified"
    return {"ok": True, "status": status, "cards": results, "verified": verified,
            "errorDetail": str(error) if error else ""}


def apply_reposition(settings, series_id, payload):
    preview_id = payload.get("previewJobId")
    if not isinstance(preview_id, str):
        raise VocabularyReportError("Preview is required before Reposition")
    with _apply_lock:
        job = get_job(preview_id)
        if not job or job["kind"] != "vocabulary-preparation-preview" or job["status"] != "completed":
            raise VocabularyReportError("Preview expired; preview again")
        original = job["result"]
        if original["seriesId"] != series_id or not original["canApply"]:
            raise VocabularyReportError("Reposition is unavailable for this preview")
        if {"episodeIds", "start", "count"}.intersection(payload):
            scope = preparation_request_scope(payload)
            if "episodeIds" in scope:
                differs = set(scope["episodeIds"]) != set(original["scope"].get("episodeIds", []))
            else:
                differs = scope != original["scope"]
            if differs:
                raise VocabularyReportError("Episode scope changed; preview again")
        if ("revision" in payload and payload["revision"] != original["revision"]
                or "selected" in payload and list(dict.fromkeys(payload["selected"])) != original["selected"]):
            raise VocabularyReportError("Selection or revision changed; preview again")
        if preview_id in _apply_results:
            return _apply_results[preview_id]
        current = preview_reposition(settings, series_id, {
            **original["scope"], "revision": original["revision"], "selected": original["selected"],
        })
        if (not current["canApply"] or current["expected"] != original["expected"]
                or current["skipped"] != original["skipped"]
                or current["queuePlan"]["token"] != original["queuePlan"]["token"]):
            raise VocabularyReportError("Queue changed; preview again before confirming")
        url = read_anki_highlight_settings(settings)["ankiUrl"]
        error = None
        try:
            anki_client.request(url, APPLY_ACTION, {"expected": original["expected"],
                                                    "token": original["queuePlan"]["token"]})
        except (RuntimeError, ValueError, OSError) as exc:
            error = exc
        # Remember the attempt before querying again. A lost response must never cause a retry.
        _apply_results[preview_id] = {"ok": True, "status": "unknown", "cards": [], "errorDetail": str(error or "")}
        while len(_apply_results) > 200:
            _apply_results.popitem(last=False)
        result = _confirmed_result(url, original, error)
        _apply_results[preview_id] = result
        return result
