"""Guarded use of Anki's native Reposition operation."""
import hashlib
import json

from anki.errors import NotFoundError


def _digest(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def _eligible(col, card):
    return (card.type == 0 and card.queue == 0 and card.reps == 0 and not card.odid
            and not col.decks.is_filtered(card.did))


def _state(col, card):
    return {"cardId": card.id, "noteId": card.nid, "deck": col.decks.name(card.did), "due": card.due,
            "type": int(card.type), "queue": int(card.queue), "reps": card.reps,
            "fieldsHash": _digest(dict(card.note().items()))}


def _cards(col, expected):
    if not isinstance(expected, list) or not expected:
        raise ValueError("Select at least one card")
    cards, seen = [], set()
    for item in expected:
        if not isinstance(item, dict) or type(item.get("cardId")) is not int:
            raise ValueError("Invalid card identity")
        cid = item["cardId"]
        if cid in seen:
            continue
        seen.add(cid)
        try:
            card = col.get_card(cid)
        except NotFoundError:
            raise ValueError("A selected card no longer exists; preview again") from None
        state = _state(col, card)
        if not _eligible(col, card) or any(state.get(key) != item.get(key) for key in (
            "noteId", "deck", "due", "fieldsHash",
        )):
            raise ValueError("A selected card changed; preview again")
        cards.append((card, state))
    return cards


def preview(col, expected):
    cards = _cards(col, expected)
    positions, planned = {}, []
    for card, state in cards:
        position = positions.setdefault(card.nid, len(positions))
        planned.append({**state, "targetDue": position})
    selected = {card.id for card, _ in cards}
    target_decks = {card.did for card, _ in cards}
    overlaps, other_overlaps = [], []
    last_position = len(positions) - 1
    for cid in col.find_cards("is:new"):
        if cid in selected:
            continue
        card = col.get_card(cid)
        if _eligible(col, card) and card.due <= last_position:
            other = overlaps if card.did in target_decks else other_overlaps
            other.append((card.id, card.did, card.due))
    configs = {str(did): {key: conf.get(key) for key in ("newGatherPriority", "newSortOrder", "new")}
               for did in sorted(target_decks) if (conf := col.decks.config_dict_for_deck_id(did))}
    token = _digest([planned, sorted(overlaps), sorted(other_overlaps), configs])
    return {"token": token, "cards": planned, "startPosition": 0, "step": 1, "shift": False,
            "overlapCount": len(overlaps), "otherDeckOverlapCount": len(other_overlaps),
            "alreadyPositioned": all(card["due"] == card["targetDue"] for card in planned)}


def apply(col, expected, token):
    plan = preview(col, expected)
    if plan["token"] != token:
        raise ValueError("Queue changed; preview again before confirming")
    changed = None
    if not plan["alreadyPositioned"]:
        changed = col.sched.reposition_new_cards(
            [item["cardId"] for item in plan["cards"]], starting_from=0,
            step_size=1, randomize=False, shift_existing=False,
        )
    actual = []
    for item in plan["cards"]:
        card = col.get_card(item["cardId"])
        actual.append({**_state(col, card), "targetDue": item["targetDue"]})
    return {"cards": actual, "changed": changed.count if changed is not None else 0}, changed
