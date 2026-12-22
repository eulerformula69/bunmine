from collections import defaultdict
from copy import deepcopy
import json
import hashlib

from backend.services.anki_highlight_store import (
    read_anki_highlight_settings, read_known_anki_data, read_words_file, known_basic_words_path, write_json_atomic,
)
from backend.services.anki_readings import card_reading, note_reading, vocabulary_index
from backend.services.lexical_matching import match_units
from backend.services.series_names import read_series_names
from backend.services.vocabulary_coverage import calculate_coverage, _complete, _eligible_indices
from backend.services.subtitle_analysis import (
    VocabularyReportError, cached_cues as _cached_cues,
    coverage_sources as _coverage_sources, coverage_input_revision as _coverage_revision,
)
from backend.text_processing import normalize_key


def _scope(settings, series_id, payload):
    start, count = payload.get("start", 1), payload.get("count", 0)
    if type(start) is not int or type(count) is not int or start < 1 or count < 0:
        raise VocabularyReportError("Invalid episode range")
    series, eligible, files = _coverage_sources(settings, series_id)
    ordered = list(eligible) if isinstance(eligible, list) else sorted(eligible)
    selected = ordered[start - 1:start - 1 + count if count else None]
    if not selected:
        raise VocabularyReportError("Episode range is empty")
    files = [item for item in files if item["episodeId"] in selected]
    snapshot = read_known_anki_data(settings)
    config = read_anki_highlight_settings(settings)
    words = vocabulary_index(snapshot["words"], read_words_file(known_basic_words_path(settings)))
    ignored_names = read_series_names(settings, series_id)
    revision = _coverage_revision(selected, files, (words, snapshot, config), ignored_names)
    return series, selected, files, snapshot, config, words, revision, ignored_names


def _identity(match, units, readings):
    key = match["key"]
    unit = units[match["first"]]
    reading = ""
    if key in readings and (match["basis"] == "word" or key in unit.get("equivalents", [])):
        reading = card_reading(unit, key)
    return key, reading


def _metadata(words, key, reading):
    candidates = [(word, info) for word, info in words.get(key, [])
                  if not reading or note_reading(info.get("fields")) == reading]
    if len(candidates) != 1:
        return key, {}
    return candidates[0]


def preparation_rows(cues, words, statuses, readings, *, observe=None, ignored_names=()):
    rows = {}
    index = defaultdict(list)
    for word, info in words.items():
        if isinstance(info, dict):
            index[normalize_key(word)].append((word, info))
    for sequence, cue in enumerate(cues):
        units = cue["tokens"]
        complete = _complete(cue["sentence"], units)
        eligible = set(_eligible_indices(cue["sentence"], units, ignored_names)) if complete else set()
        if observe is not None:
            observe(cue, complete, eligible)
        if not eligible:
            continue
        for match in match_units(units, statuses, readings)["highlights"]:
            if match["status"] != "new" or not eligible.intersection(match["coveredUnitIndices"]):
                continue
            key, reading = _identity(match, units, readings)
            if reading and readings[key].get(reading) != "new":
                continue
            identity = json.dumps([key, reading], ensure_ascii=False, separators=(",", ":"))
            if identity not in rows:
                word, info = _metadata(index, key, reading)
                rows[identity] = {"id": identity, "key": key, "word": word,
                                  "reading": reading or note_reading(info.get("fields")),
                                  "identityReading": reading, "deck": info.get("deck", ""),
                                  "cardIds": info.get("cardIds", []), "noteId": info.get("noteId"),
                                  "count": 0, "episodes": [], "firstEpisode": cue["episode"],
                                  "firstEpisodeId": cue["episodeId"], "firstStart": cue["start"],
                                  "firstOrder": sequence,
                                  "example": cue["sentence"]}
            row = rows[identity]
            row["count"] += 1
            if cue["episodeId"] not in row["episodes"]:
                row["episodes"].append(cue["episodeId"])
    return sorted(rows.values(), key=lambda row: (-row["count"], -len(row["episodes"]), row["id"]))


def _plan_statuses(identities, statuses, readings):
    result = {}
    for identity in identities:
        try:
            key, reading = json.loads(identity)
            if not isinstance(key, str) or not isinstance(reading, str):
                continue
        except (ValueError, TypeError):
            continue
        result[identity] = (readings.get(key, {}).get(reading, "unknown") if reading and key in readings
                            else statuses.get(key, "unknown"))
    return result


def preparation_revision(settings, series_id, payload):
    *_, revision, _ = _scope(settings, series_id, payload)
    return {"ok": True, "revision": revision}


def cached_preparation_result(settings, series_id, payload):
    """Check a persisted report without performing subtitle analysis."""
    if payload.get("force"):
        return None
    cache_scope = f"preparation-v1:{series_id}:{payload.get('start', 1)}:{payload.get('count', 0)}"
    cache_key = hashlib.sha256(cache_scope.encode()).hexdigest()
    cache = settings.data_dir / "preparation-cache" / f"{cache_key}.json"
    if not cache.is_file():
        return None
    _, _, _, _, _, words, revision, _ = _scope(settings, series_id, payload)
    try:
        saved = json.loads(cache.read_text(encoding="utf-8"))
        if (isinstance(saved, dict) and saved.get("ok") is True
                and saved.get("seriesId") == series_id and saved.get("revision") == revision
                and isinstance(saved.get("rows"), list)):
            return {**saved, "planStatuses": _plan_statuses(payload.get("selected", []), *words), "cached": True}
    except (OSError, ValueError, TypeError, AttributeError, UnicodeError):
        pass
    return None


def collect_preparation(settings, series_id, payload):
    series, selected, files, snapshot, config, words, revision, ignored_names = _scope(settings, series_id, payload)
    cache_scope = f"preparation-v1:{series_id}:{payload.get('start', 1)}:{payload.get('count', 0)}"
    cache_key = hashlib.sha256(cache_scope.encode()).hexdigest()
    cache = settings.data_dir / "preparation-cache" / f"{cache_key}.json"
    if not payload.get("force"):
        try:
            saved = json.loads(cache.read_text(encoding="utf-8"))
            if saved.get("revision") == revision and isinstance(saved.get("rows"), list):
                return {**saved, "planStatuses": _plan_statuses(payload.get("selected", []), *words), "cached": True}
        except (OSError, ValueError, TypeError, AttributeError, UnicodeError):
            pass
    incomplete = 0
    analyzed = set()

    def observe(cue, complete, eligible):
        nonlocal incomplete
        if not complete:
            incomplete += 1
        elif eligible:
            analyzed.add(cue["episodeId"])

    rows = preparation_rows(_cached_cues(settings, files), snapshot["words"], *words,
                            observe=observe, ignored_names=ignored_names)
    if revision != _scope(settings, series_id, payload)[-2]:
        raise VocabularyReportError("Subtitles or vocabulary changed during analysis; refresh the report")
    result = {"ok": True, "seriesId": series_id, "title": series["title"], "revision": revision,
            "episodeCount": len(selected), "subtitleEpisodeCount": len(files), "updatedAt": snapshot.get("updatedAt"),
            "stale": not snapshot.get("updatedAt") or any(
                snapshot.get(key) != config.get(key) for key in ("decks", "wordFields")),
            "analyzedEpisodeCount": len(analyzed), "incompleteCueCount": incomplete, "rows": rows,
            "planStatuses": _plan_statuses(payload.get("selected", []), *words)}
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(cache, {**result, "planStatuses": {}})
    except OSError:
        pass
    return {**result, "cached": False}


def simulate_preparation(settings, series_id, payload):
    _, _, files, snapshot, _, words, revision, ignored_names = _scope(settings, series_id, payload)
    if revision != payload.get("revision"):
        raise VocabularyReportError("Report is stale; refresh before simulation")
    cues = list(_cached_cues(settings, files))
    rows = preparation_rows(cues, snapshot["words"], *words, ignored_names=ignored_names)
    selected = set(payload.get("selected", []))
    statuses, readings = deepcopy(words)
    for row in rows:
        if row["id"] not in selected:
            continue
        key, reading = row["key"], row["identityReading"]
        if reading:
            readings[key][reading] = "young"
        else:
            statuses[key] = "young"
    before = calculate_coverage(cues, *words, ignored_names=ignored_names)
    after = calculate_coverage(cues, statuses, readings, ignored_names=ignored_names)
    if revision != _scope(settings, series_id, payload)[-2]:
        raise VocabularyReportError("Report is stale; refresh before simulation")
    return {"ok": True, "before": before["total"], "after": after["total"]}
