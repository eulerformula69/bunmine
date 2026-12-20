from collections import defaultdict
from copy import deepcopy
import json

from backend.services.anki_highlight_store import (
    read_anki_highlight_settings, read_known_anki_data, read_words_file, known_basic_words_path,
)
from backend.services.anki_readings import has_dictionary_reading, note_reading, vocabulary_index
from backend.services.lexical_matching import match_units
from backend.services.vocabulary_coverage import calculate_coverage, _complete, _eligible_indices
from backend.services.vocabulary_report_service import (
    VocabularyReportError, _cached_cues, _coverage_sources, _coverage_revision,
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
    revision = _coverage_revision(selected, files, (words, snapshot, config))
    return series, selected, files, snapshot, config, words, revision


def _identity(match, units, readings):
    key = match["key"]
    unit = units[match["first"]]
    reading = ""
    if (key in readings and has_dictionary_reading(unit)
            and (match["basis"] == "word" or key in unit.get("equivalents", []))):
        reading = normalize_key(unit.get("reading"))
    return key, reading


def _metadata(words, key, reading):
    candidates = [(word, info) for word, info in words.get(key, [])
                  if not reading or note_reading(info.get("fields")) == reading]
    if len(candidates) != 1:
        return key, {}
    return candidates[0]


def preparation_rows(cues, words, statuses, readings):
    rows = {}
    index = defaultdict(list)
    for word, info in words.items():
        if isinstance(info, dict):
            index[normalize_key(word)].append((word, info))
    for sequence, cue in enumerate(cues):
        units = cue["tokens"]
        if not _complete(cue["sentence"], units):
            continue
        eligible = set(_eligible_indices(cue["sentence"], units))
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


def collect_preparation(settings, series_id, payload):
    series, selected, files, snapshot, config, words, revision = _scope(settings, series_id, payload)
    incomplete = 0
    analyzed = set()

    def observed_cues():
        nonlocal incomplete
        for cue in _cached_cues(settings, files):
            if _complete(cue["sentence"], cue["tokens"]):
                if next(_eligible_indices(cue["sentence"], cue["tokens"]), None) is not None:
                    analyzed.add(cue["episodeId"])
            else:
                incomplete += 1
            yield cue

    rows = preparation_rows(observed_cues(), snapshot["words"], *words)
    if revision != _scope(settings, series_id, payload)[-1]:
        raise VocabularyReportError("Subtitles or vocabulary changed during analysis; refresh the report")
    return {"ok": True, "seriesId": series_id, "title": series["title"], "revision": revision,
            "episodeCount": len(selected), "subtitleEpisodeCount": len(files), "updatedAt": snapshot.get("updatedAt"),
            "stale": not snapshot.get("updatedAt") or any(
                snapshot.get(key) != config.get(key) for key in ("decks", "wordFields")),
            "analyzedEpisodeCount": len(analyzed), "incompleteCueCount": incomplete, "rows": rows,
            "planStatuses": _plan_statuses(payload.get("selected", []), *words)}


def simulate_preparation(settings, series_id, payload):
    _, _, files, snapshot, _, words, revision = _scope(settings, series_id, payload)
    if revision != payload.get("revision"):
        raise VocabularyReportError("Report is stale; refresh before simulation")
    cues = list(_cached_cues(settings, files))
    rows = preparation_rows(cues, snapshot["words"], *words)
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
    before = calculate_coverage(cues, *words)
    after = calculate_coverage(cues, statuses, readings)
    if revision != _scope(settings, series_id, payload)[-1]:
        raise VocabularyReportError("Report is stale; refresh before simulation")
    return {"ok": True, "before": before["total"], "after": after["total"]}
