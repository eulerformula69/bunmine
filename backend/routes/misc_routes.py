from secrets import token_urlsafe

from backend.api_response import error_response
from backend.services.anki_client import AnkiConnectionError
from backend.services.anki_word_sync_service import (
    refresh_vocabulary,
    _refresh_single_known_anki_word_from_anki,
    refresh_known_anki_words_if_stale,
)

from flask import Blueprint, jsonify, request

from backend.services.anki_readings import reading_statuses
from backend.services.anki_highlight_store import (
    serialized_store_update,
    anki_highlight_settings_path as _anki_highlight_settings_path,
    known_basic_words_path as _known_basic_words_path,
    known_anki_words_path as _known_anki_words_path,
    read_anki_highlight_settings as _read_anki_highlight_settings,
    read_known_anki_data as _read_known_anki_data, read_player_words,
    read_words_file as _read_words_file,
    write_anki_highlight_settings as _write_anki_highlight_settings,
    write_known_anki_data as _write_known_anki_data,
    write_words_file as _write_words_file,
)
from backend.settings import current_settings

misc_bp = Blueprint("misc", __name__)


@misc_bp.route("/known-basic-words", methods=["GET"])
def get_known_basic_words():
    words_path = _known_basic_words_path()
    if not words_path.exists():
        return jsonify({"words": [], "source": words_path.name, "exists": False})

    return jsonify({"words": _read_words_file(words_path), "source": words_path.name, "exists": True})


# Undo belongs to one insertion, never to a later addition of the same word.
_pending_undo = {}


@misc_bp.post("/known-basic-words/undo")
@serialized_store_update
def undo_known_basic_word():
    path = _known_basic_words_path()
    data = request.get_json(silent=True) or {}
    if not isinstance(data, dict) or not isinstance(data.get("word"), str):
        return error_response("Word is required", 400)
    word = data["word"].strip()
    key = (path, word)
    token = data.get("undoToken")
    if not token or _pending_undo.get(key) != token:
        return jsonify({"ok": True, "removed": False, "known": word in _read_words_file(path)})
    words = _read_words_file(path)
    if word in words:
        words.remove(word)
        _write_words_file(path, words)
    del _pending_undo[key]
    return jsonify({"ok": True, "removed": True})


@misc_bp.route("/known-basic-words/add", methods=["POST"])
@serialized_store_update
def add_known_basic_word():
    words_path = _known_basic_words_path()
    data = request.get_json(silent=True) or {}
    if not isinstance(data, dict) or not isinstance(data.get("word"), str):
        return error_response("Word is required", 400)
    word = data["word"].strip()
    if not word:
        return jsonify({"error": "Word is required"}), 400
    if len(word) > 80:
        return jsonify({"error": "Word is too long"}), 400

    words = _read_words_file(words_path) if words_path.exists() else []
    added = word not in words
    token = None
    if added:
        words = _write_words_file(words_path, [*words, word])
        token = token_urlsafe()
        _pending_undo[words_path, word] = token
        if len(_pending_undo) > 256:
            del _pending_undo[next(iter(_pending_undo))]
    return jsonify(
        {
            "ok": True,
            "word": word,
            "added": added,
            "undoToken": token,
            "count": len(words),
            "source": words_path.name,
        }
    )


@misc_bp.route("/known-anki-words", methods=["GET"])
def get_known_anki_words():
    if request.args.get("view") == "player":
        data = read_player_words()
    else:
        data = _read_known_anki_data()
        for info in data["words"].values():
            if isinstance(info, dict) and (choices := reading_statuses(info)):
                info["readingStatuses"] = choices
    return jsonify({"found": True, "data": data, "source": _known_anki_words_path().name})


@misc_bp.route("/known-anki-words", methods=["POST"])
@serialized_store_update
def save_known_anki_words():
    data = request.get_json(silent=True) or {}
    if not isinstance(data, dict) or not isinstance(data.get("words"), dict):
        return jsonify({"error": "Invalid known-anki-words payload"}), 400

    saved = _write_known_anki_data(data)
    return jsonify({"ok": True, "source": _known_anki_words_path().name, "count": len(saved.get("words", {}))})


@misc_bp.route("/known-anki-words/auto-refresh-settings", methods=["GET"])
def get_known_anki_auto_refresh_settings():
    settings = _read_anki_highlight_settings()
    safe_settings = {key: value for key, value in settings.items() if key != "ankiUrl"}
    safe_settings["hasAnkiUrl"] = bool(settings.get("ankiUrl"))
    return jsonify({"ok": True, "settings": safe_settings, "source": _anki_highlight_settings_path().name})


@misc_bp.route("/known-anki-words/auto-refresh-settings", methods=["POST"])
@serialized_store_update
def save_known_anki_auto_refresh_settings():
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict):
        return jsonify({"error": "Invalid auto-refresh settings payload"}), 400

    saved = _read_anki_highlight_settings()
    merged = {**saved}

    for key in ("ankiUrl", "decks", "wordFields", "sentenceFields", "autoRefresh"):
        if key in payload:
            merged[key] = payload[key]
    if "autoRefresh" in payload:
        merged["autoRefresh"] = str(payload.get("autoRefresh") or "off").strip().lower()

    settings = _write_anki_highlight_settings(merged)
    safe_settings = {key: value for key, value in settings.items() if key != "ankiUrl"}
    safe_settings["hasAnkiUrl"] = bool(settings.get("ankiUrl"))
    return jsonify({"ok": True, "settings": safe_settings, "source": _anki_highlight_settings_path().name})


@misc_bp.route("/known-anki-words/stale-check", methods=["POST"])
def stale_check_known_anki_words():
    """Run the same daily/weekly stale check when the player opens.

    This covers the common workflow where the server was started before Anki,
    or where startup auto-refresh failed/skipped and the player is opened later.
    It still respects the daily/weekly interval; it is not a forced sync.
    """
    payload = request.get_json(silent=True) or {}
    context = str(payload.get("context") or "player").strip().lower()
    if context not in {"player", "startup"}:
        context = "player"

    return jsonify(refresh_known_anki_words_if_stale(context))


@misc_bp.route("/known-anki-words/refresh-note", methods=["POST"])
def refresh_known_anki_word_from_note():
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict):
        return jsonify({"error": "Invalid refresh-note payload"}), 400

    return jsonify(_refresh_single_known_anki_word_from_anki(payload))


@misc_bp.route("/known-anki-words/refresh", methods=["POST"])
def refresh_known_anki_words():
    payload = request.get_json(silent=True) or {}
    if not isinstance(payload, dict):
        return jsonify({"error": "Invalid refresh payload"}), 400

    try:
        return jsonify(refresh_vocabulary(current_settings(), payload))
    except AnkiConnectionError:
        return error_response(
            "AnkiConnect did not respond. Make sure Anki is open and try again.",
            503, "ANKI_CONNECTION_FAILED",
        )
