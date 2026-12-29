from collections import defaultdict
from copy import deepcopy
import json
import hashlib

from backend.services.job_service import check_cancelled
from backend.services.anki_highlight_store import (
    read_anki_highlight_settings, write_json_atomic,
)
from backend.services.anki_readings import card_reading, note_reading
from backend.services.lexical_matching import match_units
from backend.services.vocabulary_context import load_context
from backend.services.vocabulary_coverage import _complete, _eligible_indices
from backend.services.subtitle_analysis import (
    VocabularyReportError, coverage_sources as _coverage_sources, scoped_sources, validate_episode_ids,
)
from backend.text_processing import normalize_key


def preparation_request_scope(payload):
    if "episodeIds" in payload:
        if "start" in payload or "count" in payload:
            raise VocabularyReportError("Use episodeIds or a positional range, not both")
        return {"episodeIds": validate_episode_ids(payload["episodeIds"])}
    start, count = payload.get("start", 1), payload.get("count", 0)
    if type(start) is not int or type(count) is not int or start < 1 or count < 0:
        raise VocabularyReportError("Invalid episode range")
    return {"start": start, "count": count}


def preparation_sources(settings, series_id, payload):
    scope = preparation_request_scope(payload)
    if "episodeIds" in scope:
        return scoped_sources(settings, series_id, scope["episodeIds"])
    start, count = scope["start"], scope["count"]
    series, eligible, files = _coverage_sources(settings, series_id)
    ordered = list(eligible) if isinstance(eligible, list) else sorted(eligible)
    selected = ordered[start - 1:start - 1 + count if count else None]
    if not selected:
        raise VocabularyReportError("Episode range is empty")
    files = [item for item in files if item["episodeId"] in selected]
    return series, selected, files


def _scope(settings, series_id, payload):
    series, selected, files = preparation_sources(settings, series_id, payload)
    context = load_context(settings, series_id, selected, files)
    config = read_anki_highlight_settings(settings)
    snapshot = context.snapshot
    metadata = [(word, info.get("noteId"), info.get("cardIds"), info.get("deck"), note_reading(info.get("fields")))
                for word, info in sorted(snapshot["words"].items()) if isinstance(info, dict)]
    inputs = [selected, context.revision, metadata, bool(snapshot.get("updatedAt")),
              [(source.get("decks"), source.get("wordFields")) for source in (snapshot, config)]]
    revision = hashlib.sha256(json.dumps(inputs, ensure_ascii=False).encode()).hexdigest()
    return series, context, config, revision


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
        check_cancelled()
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
    _, context, _, revision = _scope(settings, series_id, payload)
    return {"ok": True, "revision": revision, "updatedAt": context.snapshot.get("updatedAt")}


def _cache_path(settings, series_id, payload):
    scope = preparation_request_scope(payload)
    if "episodeIds" in scope:
        scope["episodeIds"] = sorted(scope["episodeIds"])
    cache_scope = json.dumps(["preparation-v2", series_id, scope])
    cache_key = hashlib.sha256(cache_scope.encode()).hexdigest()
    return settings.data_dir / "preparation-cache" / f"{cache_key}.json"


def cached_preparation_result(settings, series_id, payload, *, scope=None):
    cache = _cache_path(settings, series_id, payload)
    if payload.get("force") or not cache.is_file():
        return None
    _, context, _, revision = scope or _scope(settings, series_id, payload)
    try:
        saved = json.loads(cache.read_text(encoding="utf-8"))
        if (isinstance(saved, dict) and saved.get("ok") is True
                and saved.get("seriesId") == series_id and saved.get("revision") == revision
                and isinstance(saved.get("rows"), list)):
            return {**saved, "updatedAt": context.snapshot.get("updatedAt"),
                    "planStatuses": _plan_statuses(payload.get("selected", []), *context.words), "cached": True}
    except (OSError, ValueError, TypeError, AttributeError, UnicodeError):
        pass
    return None


def collect_preparation(settings, series_id, payload):
    scope = _scope(settings, series_id, payload)
    cached = cached_preparation_result(settings, series_id, payload, scope=scope)
    if cached:
        return cached
    series, context, config, revision = scope
    snapshot, words = context.snapshot, context.words
    cache = _cache_path(settings, series_id, payload)
    incomplete = 0
    analyzed = set()

    def observe(cue, complete, eligible):
        nonlocal incomplete
        if not complete:
            incomplete += 1
        elif eligible:
            analyzed.add(cue["episodeId"])

    rows = preparation_rows(context.cues(), snapshot["words"], *words,
                            observe=observe, ignored_names=context.names)
    if revision != _scope(settings, series_id, payload)[-1]:
        raise VocabularyReportError("Subtitles or vocabulary changed during analysis; refresh the report")
    result = {"ok": True, "seriesId": series_id, "title": series["title"], "revision": revision,
            **context.scope_metadata,
            "updatedAt": snapshot.get("updatedAt"),
            "stale": not snapshot.get("updatedAt") or any(
                snapshot.get(key) != config.get(key) for key in ("decks", "wordFields")),
            "analyzedEpisodeCount": len(analyzed), "incompleteCueCount": incomplete, "rows": rows,
            "planStatuses": _plan_statuses(payload.get("selected", []), *words)}
    try:
        cache.parent.mkdir(parents=True, exist_ok=True)
        write_json_atomic(cache, {**result, "planStatuses": {}}, compact=True)
    except OSError:
        pass
    return {**result, "cached": False}


def simulate_preparation(settings, series_id, payload):
    scope = _scope(settings, series_id, payload)
    _, context, _, revision = scope
    words = context.words
    if revision != payload.get("revision"):
        raise VocabularyReportError("Report is stale; refresh before simulation")
    cues = list(context.cues())
    saved = cached_preparation_result(settings, series_id, payload, scope=scope)
    rows = saved["rows"] if saved else preparation_rows(
        cues, context.snapshot["words"], *words, ignored_names=context.names,
    )
    selected = set(payload.get("selected", []))
    statuses, readings = deepcopy(words)
    picked = []
    for row in rows:
        if row["id"] not in selected:
            continue
        picked.append({"targetId": row["id"], "word": row["word"], "reading": row["reading"]})
        key, reading = row["key"], row["identityReading"]
        if reading:
            readings[key][reading] = "young"
        else:
            statuses[key] = "young"
    result = context.simulate(cues, statuses, readings, with_scope=True)
    if revision != _scope(settings, series_id, payload)[-1]:
        raise VocabularyReportError("Report is stale; refresh before simulation")
    return {**result, "revision": revision, "selectedTargets": picked,
            "selectedCount": len(picked), "appliedCount": len(picked)}
