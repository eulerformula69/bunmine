from concurrent.futures import Future
from threading import Lock
import json
from time import monotonic
from dataclasses import dataclass

from backend.services.anki_snapshot import fetch_snapshot, fetch_cards_info, fetch_notes
from backend.settings import Settings
from backend.services.anki_client import (
    AnkiConnectionError,
    request as _anki_request,
)
from backend.services.anki_readings import merge_reading, reading_statuses, vocabulary_index
from backend.services.anki_highlight_store import (
    serialized_store_update, store_lock,
    read_analysis_snapshot, update_known_anki_words,
    normalize_highlight_settings,
    known_anki_words_path as _known_anki_words_path,
    merge_refresh_payload_with_saved_settings as _merge_refresh_payload_with_saved_settings,
    read_anki_highlight_settings as _read_anki_highlight_settings,
    read_known_anki_data as _read_known_anki_data,
    write_anki_highlight_settings as _write_anki_highlight_settings,
    write_known_anki_data as _write_known_anki_data,
)
from backend.services.anki_word_model import (
    _is_auto_refresh_stale,
    _normalize_highlight_word,
    _pick_better_status,
    _utc_now_iso,
)


@dataclass(frozen=True)
class RefreshRequest:
    anki_url: str
    decks: list[str]
    word_fields: list[str]
    sentence_fields: list[str]
    auto_refresh: str
    full_rebuild: bool

    @classmethod
    def parse(cls, payload: dict) -> "RefreshRequest":
        normalized = normalize_highlight_settings(payload)
        for key, message in (
            ("ankiUrl", "ankiUrl is required"),
            ("decks", "At least one deck is required"),
            ("wordFields", "At least one word field is required"),
        ):
            if not normalized[key]:
                raise ValueError(message)
        return cls(normalized["ankiUrl"], normalized["decks"], normalized["wordFields"],
                   normalized["sentenceFields"], normalized["autoRefresh"], bool(payload.get("fullRebuild")))


def _fetch_cards_info(url, ids):
    return fetch_cards_info(_anki_request, url, ids)


def _merge_words(notes, next_words, checked_at):
    imported_words = 0
    skipped_locked_words = 0
    status_checked_notes = 0

    for note_id, note in notes.items():
        words = note.words
        if note.status is None:
            skipped_locked_words += len(words)
            continue

        status_checked_notes += 1
        status = note.status
        for word in words:
            old_next_info = next_words.get(word) if isinstance(next_words.get(word), dict) else {}
            best_status = _pick_better_status(old_next_info.get("status"), status)

            try:
                normalized_note_id = int(note_id)
            except ValueError:
                normalized_note_id = None

            next_words[word] = {
                **old_next_info,
                **merge_reading(old_next_info, note.fields, status),
                "status": best_status,
                "noteId": normalized_note_id,
                "cardIds": note.card_ids,
                "deck": note.deck,
                "fields": note.fields,
                "lastCheckedAt": checked_at,
                "locked": best_status == "mature",
            }
            imported_words += 1

    return imported_words, skipped_locked_words, status_checked_notes


_pending = {}
_pending_lock = Lock()


def refresh_vocabulary(settings, options):
    """Share concurrent manual requests before taking the store lock."""
    key = (settings.anki_highlight_dir, json.dumps(options, sort_keys=True))
    with _pending_lock:
        existing = _pending.get(key)
        if existing is None:
            _pending[key] = future = Future()
    if existing is not None:
        return existing.result()
    try:
        with store_lock:
            payload = _merge_refresh_payload_with_saved_settings(options, settings)
            result = _refresh_known_anki_words_from_anki(payload, settings)
        future.set_result(result)
        return result
    except BaseException as error:
        future.set_exception(error)
        raise
    finally:
        with _pending_lock:
            del _pending[key]


@serialized_store_update
def _refresh_known_anki_words_from_anki(payload: dict, settings: Settings | None = None) -> dict:
    request = RefreshRequest.parse(payload)
    anki_url = request.anki_url
    deck_names = request.decks
    word_fields = request.word_fields
    sentence_fields = request.sentence_fields
    full_rebuild = request.full_rebuild
    auto_refresh = request.auto_refresh

    checked_at = _utc_now_iso()
    saved_settings = _read_anki_highlight_settings(settings)
    refresh_started = monotonic()
    previous = read_analysis_snapshot(settings)
    next_words = {}
    batch = fetch_snapshot(request, _anki_request)
    imported_words, skipped_locked_words, status_checked_notes = _merge_words(
        batch.notes, next_words, checked_at,
    )

    result_data = _write_known_anki_data(
        {
            "updatedAt": checked_at,
            "decks": deck_names,
            "wordFields": word_fields,
            "sentenceFields": sentence_fields,
            "words": next_words,
        },
        settings, notes=batch.notes,
    )

    _write_anki_highlight_settings(
        {
            **saved_settings,
            "ankiUrl": anki_url,
            "decks": deck_names,
            "wordFields": word_fields,
            "sentenceFields": sentence_fields,
            "autoRefresh": auto_refresh,
            "lastManualRefreshAt": checked_at
            if not payload.get("autoRun")
            else saved_settings.get("lastManualRefreshAt"),
            "lastAutoRefreshAt": checked_at if payload.get("autoRun") else saved_settings.get("lastAutoRefreshAt"),
            "lastAutoRefreshError": None,
        },
        settings,
    )

    old_statuses, old_readings = vocabulary_index(previous.get("words", {}), [])
    new_statuses, new_readings = vocabulary_index(result_data["words"], [])
    old_keys, new_keys = set(old_statuses), set(new_statuses)
    changed = sum(
        old_statuses[key] != new_statuses[key] or old_readings.get(key) != new_readings.get(key)
        for key in old_keys & new_keys
    )
    total_seconds = monotonic() - refresh_started
    return {
        "ok": True,
        "changes": {"added": len(new_keys - old_keys), "removed": len(old_keys - new_keys),
                    "changed": changed},
        "cardMode": batch.mode,
        "timings": {"snapshotSeconds": round(batch.notes_seconds + batch.cards_seconds, 3),
                    "notesSeconds": None if batch.mode == "addon-snapshot" else round(batch.notes_seconds, 3),
                    "cardsSeconds": None if batch.mode == "addon-snapshot" else round(batch.cards_seconds, 3),
                    "otherSeconds": round(total_seconds - batch.notes_seconds - batch.cards_seconds, 3),
                    "totalSeconds": round(total_seconds, 3)},
        "updatedAt": checked_at,
        "source": _known_anki_words_path(settings).name,
        "count": len(result_data["words"]),
        "notesFound": batch.count,
        "notesChecked": status_checked_notes,
        "cardsChecked": batch.card_count,
        "discoveredWords": imported_words,
        "importedWords": imported_words,
        "preservedLockedWords": 0,
        "skippedLockedWords": skipped_locked_words,
        "fullRebuild": full_rebuild,
        "optimized": True,
    }


def _compact_refresh_result(result: dict) -> dict:
    """Persist a small, readable summary in anki-highlight-settings.json."""
    if not isinstance(result, dict):
        return {"ok": False, "reason": "Invalid refresh result"}
    keep = [
        "ok",
        "skipped",
        "reason",
        "count",
        "notesFound",
        "notesChecked",
        "cardsChecked",
        "discoveredWords",
        "importedWords",
        "preservedLockedWords",
        "skippedLockedWords",
        "updatedAt",
    ]
    return {key: result.get(key) for key in keep if key in result}


@serialized_store_update
def refresh_known_anki_words_auto(settings: Settings | None = None) -> dict:
    payload = _merge_refresh_payload_with_saved_settings(
        {
            "fullRebuild": False,
            "autoRun": True,
        },
        settings,
    )
    if not payload.get("ankiUrl") or not payload.get("decks") or not payload.get("wordFields"):
        result = {
            "ok": False,
            "skipped": True,
            "reason": "Run Refresh Highlight Words once manually to save Anki URL, decks and word fields.",
        }
        saved_settings = _read_anki_highlight_settings(settings)
        _write_anki_highlight_settings(
            {
                **saved_settings,
                "lastAutoRefreshResult": _compact_refresh_result(result),
            },
            settings,
        )
        return result
    try:
        result = _refresh_known_anki_words_from_anki(payload, settings)
        saved_settings = _read_anki_highlight_settings(settings)
        _write_anki_highlight_settings(
            {
                **saved_settings,
                "lastAutoRefreshError": None,
                "lastAutoRefreshResult": _compact_refresh_result(result),
            },
            settings,
        )
        return result
    except Exception as err:
        saved_settings = _read_anki_highlight_settings(settings)
        _write_anki_highlight_settings(
            {
                **saved_settings,
                "lastAutoRefreshError": str(err),
                "lastAutoRefreshResult": {"ok": False, "error": str(err)},
            },
            settings,
        )
        raise


@serialized_store_update
def refresh_known_anki_words_if_stale(context: str = "startup", settings: Settings | None = None) -> dict:
    saved_settings = _read_anki_highlight_settings(settings)
    checked_at = _utc_now_iso()

    check_at_key = "lastStartupStaleCheckAt" if context == "startup" else "lastPlayerStaleCheckAt"
    check_result_key = "lastStartupStaleCheckResult" if context == "startup" else "lastPlayerStaleCheckResult"

    _write_anki_highlight_settings({**saved_settings, check_at_key: checked_at}, settings)

    if not _is_auto_refresh_stale(saved_settings):
        result = {"ok": True, "skipped": True, "reason": "Auto-refresh is not stale."}
        latest_settings = _read_anki_highlight_settings(settings)
        _write_anki_highlight_settings(
            {
                **latest_settings,
                check_result_key: _compact_refresh_result(result),
            },
            settings,
        )
        return result

    try:
        result = refresh_known_anki_words_auto(settings)
    except AnkiConnectionError:
        result = {"ok": False, "skipped": True, "reason": "Could not connect to AnkiConnect."}
    result[f"{context}StaleCheck"] = True

    latest_settings = _read_anki_highlight_settings(settings)
    _write_anki_highlight_settings(
        {
            **latest_settings,
            check_result_key: _compact_refresh_result(result),
        },
        settings,
    )
    return result


def refresh_known_anki_words_if_stale_on_startup(settings: Settings) -> dict:
    return refresh_known_anki_words_if_stale("startup", settings)


@serialized_store_update
def _refresh_single_known_anki_word_from_anki(payload: dict) -> dict:
    anki_url = str(payload.get("ankiUrl") or "").strip()
    if not anki_url:
        saved = _read_anki_highlight_settings()
        anki_url = str(saved.get("ankiUrl") or "").strip()
    if not anki_url:
        raise ValueError("ankiUrl is required")

    raw_note_id = payload.get("noteId")
    try:
        note_id = int(raw_note_id)
    except (TypeError, ValueError):
        note_id = None

    explicit_word = _normalize_highlight_word(payload.get("word"))
    word_fields = [str(item).strip() for item in payload.get("wordFields") or [] if str(item).strip()]
    if not word_fields:
        saved = _read_anki_highlight_settings()
        word_fields = [str(item).strip() for item in saved.get("wordFields") or [] if str(item).strip()]
    if not word_fields:
        word_fields = ["Word"]

    checked_at = _utc_now_iso()

    note = None
    if note_id is not None:
        batch = fetch_notes(anki_url, [note_id], word_fields, _anki_request, monotonic(), single=True)
        note = batch.notes[str(note_id)]
    words = note.words if note else []
    if explicit_word and explicit_word not in words:
        words.append(explicit_word)
    if not words:
        raise ValueError("Could not find a word for this Anki note")

    status = note.status if note else "unknown"
    cards_checked = len(note.card_ids) if note else 0
    data = _read_known_anki_data(keys=words)
    known_words = data.get("words", {}) if isinstance(data.get("words"), dict) else {}

    updated_words = []
    for word in words:
        old_info = known_words.get(word) if isinstance(known_words.get(word), dict) else {}
        best_status = _pick_better_status(old_info.get("status"), status)
        known_words[word] = {
            **old_info,
            **merge_reading(old_info, note.fields if note else {}, status),
            **({"fields": note.fields, "cardIds": note.card_ids, "deck": note.deck} if note else {}),
            "status": best_status,
            "noteId": note_id,
            "lastCheckedAt": checked_at,
            "locked": best_status == "mature",
        }
        updated_words.append(word)

    saved_settings = _read_anki_highlight_settings()
    count = update_known_anki_words(
        {
            "updatedAt": checked_at,
            "decks": data.get("decks") or saved_settings.get("decks") or [],
            "wordFields": data.get("wordFields") or word_fields,
            "sentenceFields": data.get("sentenceFields") or saved_settings.get("sentenceFields") or [],
            "words": known_words,
        },
        {note_id: note} if note else {},
    )

    return {
        "ok": True,
        "updatedAt": checked_at,
        "source": _known_anki_words_path().name,
        "count": count,
        "noteId": note_id,
        "words": updated_words,
        "readings": {word: reading_statuses(known_words[word]) for word in updated_words},
        "status": status,
        "cardsChecked": cards_checked,
    }
