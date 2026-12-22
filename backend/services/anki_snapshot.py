"""AnkiConnect transports for a complete vocabulary snapshot."""
from dataclasses import dataclass, field
from time import monotonic

from backend.http_client import ResponseTooLargeError
from backend.services.anki_client import build_deck_query, chunked, extract_words_from_note, note_card_ids
from backend.services.anki_word_model import _card_status, _normalize_highlight_word, _pick_better_status

ACTION = "bunmineVocabularySnapshot"


@dataclass
class RefreshNote:
    words: list[str]
    card_ids: list[int]
    fields: dict = field(default_factory=dict)
    status: str | None = None
    deck: str = ""
    cards: dict = field(default_factory=dict)


@dataclass
class Snapshot:
    notes: dict
    count: int
    card_count: int
    mode: str
    notes_seconds: float
    cards_seconds: float


def _batches(call, url, action, key, ids):
    try:
        yield call(url, action, {key: ids})
    except ResponseTooLargeError:
        if len(ids) <= 1:
            raise
        mid = len(ids) // 2
        for part in (ids[:mid], ids[mid:]):
            yield from _batches(call, url, action, key, part)


def fetch_cards_info(call, url, ids):
    if not ids:
        return []
    return [card for batch in _batches(call, url, "cardsInfo", "cards", ids) for card in batch]


def _expand(batch):
    if not isinstance(batch, dict) or batch.get("version") != 1:
        raise ValueError("Unsupported Bunmine snapshot")
    for nid, mid, values, cards in batch.get("notes", []):
        names = batch.get("models", {}).get(str(mid))
        if not names or not all(isinstance(value, str) for value in values):
            raise ValueError("Invalid snapshot fields")
        for cid, deck, kind, queue, interval in cards:
            if not isinstance(deck, str) or any(type(v) is not int for v in (cid, kind, queue, interval)):
                raise ValueError("Invalid snapshot card")
        fields = {name: {"value": value, "order": index}
                  for index, (name, value) in enumerate(zip(names, values, strict=True))}
        yield {"noteId": nid, "fields": fields, "cards": [card[0] for card in cards]}, cards


def _add(note, cid, deck, status):
    if cid in note.cards or not deck:
        raise ValueError("Invalid card mapping")
    note.cards[cid] = (deck, status)
    note.status = _pick_better_status(note.status, status)
    if not note.deck or deck < note.deck:
        note.deck = deck


def _search(call, url, candidates):
    groups = {}
    for status, query in (
        ("mature", "is:review -is:learn -is:suspended -is:buried prop:ivl>=21"),
        ("young", "is:review -is:learn -is:suspended -is:buried prop:ivl<21"),
        ("new", "is:new -is:suspended -is:buried"),
        ("suspended", "is:suspended"),
    ):
        ids = call(url, "findCards", {"query": query})
        if not isinstance(ids, list):
            return {}
        for cid in candidates.intersection(ids):
            if cid in groups:
                return {}
            groups[cid] = status
    if not groups:
        return {}
    decks = call(url, "getDecks", {"cards": sorted(groups)})
    mapped = {}
    for deck, ids in decks.items():
        for cid in ids:
            if cid in mapped or cid not in groups or not deck:
                return {}
            mapped[cid] = (deck, groups[cid])
    return mapped if mapped.keys() == groups.keys() else {}


def _standard_cards(call, url, mapping, *, search=True):
    if not mapping:
        return "none"
    try:
        compact = _search(call, url, set(mapping)) if search else {}
    except (RuntimeError, ValueError, TypeError, AttributeError):
        compact = {}
    for cid, (deck, status) in compact.items():
        _add(mapping[cid], cid, deck, status)
    for ids in chunked(sorted(mapping.keys() - compact.keys()), 500):
        cards = fetch_cards_info(call, url, ids)
        for cid, card in zip(ids, cards, strict=True):
            actual = card.get("cardId") or card.get("id") or cid
            if actual not in ids or not any(k in card for k in ("type", "queue", "interval", "ivl")):
                raise ValueError("Incomplete Anki card response")
            _add(mapping[actual], actual, card.get("deckName", ""), _card_status(card))
    return "compact-search" if compact else "cardsInfo"


def fetch_snapshot(request, call):
    start = monotonic()
    ids = call(request.anki_url, "findNotes", {"query": f"({build_deck_query(request.decks)})"})
    return fetch_notes(request.anki_url, ids, request.word_fields, call, start)


def fetch_notes(url, ids, word_fields, call, start, *, single=False):
    if not isinstance(ids, list) or len(set(ids)) != len(ids):
        raise ValueError("Invalid Anki note list")
    addon = False
    if ids:
        try:
            support = call(url, "apiReflect", {"scopes": ["actions"], "actions": [ACTION]})
            addon = isinstance(support, dict) and ACTION in support.get("actions", [])
        except RuntimeError:
            pass
    notes, mapping = {}, {}
    seen = set()
    for part in chunked(ids, 1500 if addon else 250):
        expected = set(part)
        for batch in _batches(call, url, ACTION if addon else "notesInfo", "notes", part):
            rows = _expand(batch) if addon else ((row, []) for row in batch)
            for row, cards in rows:
                nid = row["noteId"]
                if nid in seen or nid not in expected:
                    raise ValueError("Unexpected Anki note")
                seen.add(nid)
                words = extract_words_from_note(row, word_fields, _normalize_highlight_word)
                if not words and not single:
                    continue
                note = RefreshNote(words, note_card_ids(row), row["fields"])
                notes[str(nid)] = note
                if not note.card_ids:
                    raise ValueError("Missing Anki cards")
                for cid in note.card_ids:
                    if cid in mapping:
                        raise ValueError("Duplicate Anki card")
                    mapping[cid] = note
                for cid, deck, kind, queue, interval in cards:
                    _add(note, cid, deck, _card_status({"type": kind, "queue": queue, "interval": interval}))
    if seen != set(ids):
        raise ValueError("Incomplete Anki note response")
    split = monotonic()
    mode = "addon-snapshot" if addon else _standard_cards(call, url, mapping, search=not single)
    if any(len(note.cards) != len(note.card_ids) for note in notes.values()):
        raise ValueError("Incomplete Anki card response")
    return Snapshot(notes, len(ids), len(mapping), mode, split - start, monotonic() - split)
