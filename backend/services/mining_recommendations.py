"""Deterministic local mining recommendation and sentence ranking engine."""
from __future__ import annotations

import bisect
import contextlib
import hashlib
import json
import logging
import sqlite3
from pathlib import Path
from threading import Lock

from backend.services.analysis_memory import reuse_analysis
from backend.services.job_service import check_cancelled
from backend.repositories.candidate_repository import recommendation_candidate_rows, recommendation_candidate_revisions
from backend.repositories.episode_repository import episode_series_id
from backend.services.anki_highlight_store import write_json_atomic
from backend.services.japanese_analysis_service import analysis_units
from backend.services.vocabulary_coverage import analyze_cue
from backend.services.mining_recommendation_scoring import (
    _load_general_frequency, _lookup_general_rank, combined_score as combined_score,
    difficulty_score as difficulty_score, general_frequency_score as general_frequency_score,
    series_frequency_score as series_frequency_score, target_identity,
)
from backend.services.mining_sentence_quality import (
    _cached_quality, _clean_jp_length, _cue_looks_incomplete, _load_quality_cache_bundle,
    _save_quality_cache_bundle, cached_merged_units, sound_label_ranges,
    evaluate_sentence_quality as evaluate_sentence_quality,
)
from backend.services.subtitle_analysis import (
    VocabularyReportError, scoped_sources,
    analysis_revision as _analysis_revision,
)
from backend.settings import Settings
from backend.text_processing import normalize_key
from backend.services.vocabulary_context import load_context

HEURISTICS_VERSION = "mining-rec-v4"

PLAYER_MIN_SCORE = 75.0
PLAYER_MIN_Q = 75.0
GENERAL_FREQ_UNKNOWN = 50.0

MAX_MERGE_CUES = 3
MAX_MERGE_JP_CHARS = 100
MAX_MERGE_GAP_SEC = 1.5

def _dedupe_cues(cues: list[dict]) -> list[dict]:
    seen = set()
    episodes: dict[int, list[dict]] = {}
    for cue in cues:
        key = (
            cue.get("episodeId"),
            round(float(cue.get("start", 0.0)), 2),
            round(float(cue.get("end", 0.0)), 2),
            cue.get("sentence", "").strip(),
        )
        if key in seen:
            continue
        seen.add(key)
        episodes.setdefault(cue["episodeId"], []).append(cue)
    # Keep episode order and equal starts stable, but merge only timeline neighbours.
    return [cue for rows in episodes.values() for cue in sorted(rows, key=lambda row: row["start"])]


def _candidate_filters(db_path: Path) -> tuple[set[tuple], set[tuple]]:
    """Return (pending_keys, rejected_pair_keys) from mining_candidates."""
    pending_keys: set[tuple] = set()
    rejected_pairs: set[tuple] = set()
    try:
        rows = recommendation_candidate_rows(db_path)
    except (sqlite3.Error, OSError) as error:
        logging.getLogger(__name__).exception("Could not read mining candidate filters")
        raise VocabularyReportError("Mining candidates unavailable; retry recommendations") from error

    for row in rows:
        try:
            snap = json.loads(row["snapshot"])
        except (TypeError, ValueError):
            continue
        word = normalize_key(str(snap.get("selectedWord") or ""))
        text = str(snap.get("combinedText") or "").strip()
        ep_id = row["episode_id"]
        if row["status"] == "pending":
            if word:
                pending_keys.add((ep_id, word))
                pending_keys.add((None, word))
        elif row["status"] == "rejected" and word and text:
            rejected_pairs.add((ep_id, word, text))
    return pending_keys, rejected_pairs


def _recommendation_sources(
    settings: Settings,
    series_id: int,
    episode_ids: list[int] | None = None,
):
    return scoped_sources(settings, series_id, episode_ids)


def _recommendation_revision(eligible, files, words, freq_meta, candidates_sig) -> str:
    fingerprints = []
    for item in files:
        path = Path(item["path"])
        stat = path.stat()
        fingerprints.append([
            item["episodeId"], item.get("trackId"), str(path), stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns,
        ])
    payload = json.dumps(
        [
            HEURISTICS_VERSION, "episode-scope-v2", "chronological-neighbors-v1",
            _analysis_revision(),
            list(eligible),
            fingerprints,
            words,
            freq_meta,
            candidates_sig,
        ],
        ensure_ascii=False,
        sort_keys=True,
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def _candidates_signature(db_path: Path) -> str:
    try:
        rows = recommendation_candidate_revisions(db_path)
        raw = json.dumps([(r["id"], r["status"], r["revision"]) for r in rows])
        return hashlib.sha256(raw.encode("utf-8")).hexdigest()
    except (sqlite3.Error, OSError) as error:
        logging.getLogger(__name__).exception("Could not read mining candidate revision")
        raise VocabularyReportError("Mining candidates unavailable; retry recommendations") from error


def _build_range_variants(cues: list[dict], jp_lengths: list[int], index: int) -> list[tuple[int, int]]:
    cue = cues[index]
    ep_id = cue["episodeId"]
    variants = [(index, index)]
    cur_len = jp_lengths[index]

    prev_ok = (
        index > 0
        and cues[index - 1]["episodeId"] == ep_id
        and 0 <= cue["start"] - cues[index - 1]["end"] <= MAX_MERGE_GAP_SEC
    )
    next_ok = (
        index + 1 < len(cues)
        and cues[index + 1]["episodeId"] == ep_id
        and 0 <= cues[index + 1]["start"] - cue["end"] <= MAX_MERGE_GAP_SEC
    )

    if prev_ok and jp_lengths[index - 1] + cur_len <= MAX_MERGE_JP_CHARS:
        variants.append((index - 1, index))
    if next_ok and cur_len + jp_lengths[index + 1] <= MAX_MERGE_JP_CHARS:
        variants.append((index, index + 1))
    if (
        prev_ok
        and next_ok
        and MAX_MERGE_CUES >= 3
        and jp_lengths[index - 1] + cur_len + jp_lengths[index + 1] <= MAX_MERGE_JP_CHARS
    ):
        variants.append((index - 1, index + 1))

    return variants


def rank_cues(
    cues: list[dict],
    statuses: dict[str, str],
    readings: dict[str, dict[str, str]],
    *,
    settings: Settings | None = None,
    freq_index: dict[str, int] | None = None,
    freq_meta: dict[str, str] | None = None,
    pending_keys: set[tuple] | None = None,
    rejected_pairs: set[tuple] | None = None,
    revision: str = "",
    max_examples: int = 3,
    min_score: float = 0.0,
    min_q: float = 0.0,
    max_unknown: int = 5,
    include_known: bool = False,
    ignored_names=(),
    analyze=analyze_cue,
) -> dict:
    """Rank subtitle cues and target words using deterministic local heuristics."""
    deduped = _dedupe_cues(cues)
    freq_index = freq_index or {}
    pending_keys = pending_keys or set()
    rejected_pairs = rejected_pairs or set()

    # First pass: analyze single cues & build series frequency counts
    analyzed = []
    target_counts: dict[str, int] = {}
    target_episodes: dict[str, set] = {}
    target_positions: dict[str, list[int]] = {}
    incomplete_flags: list[bool] = []

    for idx, cue in enumerate(deduped):
        check_cancelled()
        sentence = cue["sentence"]
        units = cue.get("tokens")
        if units is None:
            units = analysis_units(sentence)
            cue = {**cue, "tokens": units}
        res = analyze(sentence, units, statuses, readings, ignored_names)
        analyzed.append((cue, res))
        incomplete_flags.append(_cue_looks_incomplete(sentence, units) if not res["excludedReason"] else False)
        if res["excludedReason"]:
            continue
        for occ in res["occurrences"]:
            tid = target_identity(occ["lemma"], occ["reading"])
            target_counts[tid] = target_counts.get(tid, 0) + 1
            target_episodes.setdefault(tid, set()).add(cue["episodeId"])
            target_positions.setdefault(tid, []).append(idx)

    # Precompute neighbor metadata and fast lookup arrays once
    all_cues = [item[0] for item in analyzed]
    jp_lengths = [_clean_jp_length(c["sentence"]) for c in all_cues]
    utf16_lengths = [len(c["sentence"].encode("utf-16-le")) // 2 for c in all_cues]

    neighbor_meta = []
    for idx, cue in enumerate(all_cues):
        check_cancelled()
        ep_id = cue["episodeId"]
        has_prev = (
            idx > 0
            and all_cues[idx - 1]["episodeId"] == ep_id
            and 0 <= cue["start"] - all_cues[idx - 1]["end"] <= MAX_MERGE_GAP_SEC
        )
        has_next = (
            idx + 1 < len(all_cues)
            and all_cues[idx + 1]["episodeId"] == ep_id
            and 0 <= all_cues[idx + 1]["start"] - cue["end"] <= MAX_MERGE_GAP_SEC
        )
        neighbor_meta.append((
            has_prev,
            has_next,
            incomplete_flags[idx - 1] if has_prev else False,
            incomplete_flags[idx],
        ))

    # Load one batched quality cache file per heuristics version & episode set
    ep_sig = hashlib.blake2b(
        ",".join(str(x) for x in sorted({c["episodeId"] for c in all_cues})).encode(),
        digest_size=8,
    ).hexdigest()
    analysis_sig = hashlib.sha256(_analysis_revision().encode()).hexdigest()[:12] if settings else "local"
    q_scope_key = f"{HEURISTICS_VERSION}-{analysis_sig}-{ep_sig}"
    quality_bundle = _load_quality_cache_bundle(settings, q_scope_key)
    quality_dirty = [False]
    range_eval_cache: dict[tuple[int, int], dict | None] = {}

    def _eval_range(range_start: int, range_end: int) -> dict | None:
        key = (range_start, range_end)
        if key in range_eval_cache:
            return range_eval_cache[key]
        anchor_cue = all_cues[range_start]
        if range_start == range_end:
            merged_sentence = anchor_cue["sentence"]
            merged_units = anchor_cue["tokens"]
            merged_res = analyzed[range_start][1]
            start_time = anchor_cue["start"]
            end_time = anchor_cue["end"]
            has_prev, has_next, prev_inc, curr_inc = neighbor_meta[range_start]
        else:
            slice_cues = all_cues[range_start : range_end + 1]
            merged_sentence = " ".join(c["sentence"] for c in slice_cues)
            merged_units = cached_merged_units(quality_bundle, merged_sentence, quality_dirty)
            merged_res = analyze(merged_sentence, merged_units, statuses, readings, ignored_names)
            if merged_res["excludedReason"]:
                range_eval_cache[key] = None
                return None
            start_time = slice_cues[0]["start"]
            end_time = slice_cues[-1]["end"]
            has_prev = (
                range_start > 0
                and all_cues[range_start - 1]["episodeId"] == anchor_cue["episodeId"]
                and 0 <= start_time - all_cues[range_start - 1]["end"] <= MAX_MERGE_GAP_SEC
            )
            has_next = (
                range_end + 1 < len(all_cues)
                and all_cues[range_end + 1]["episodeId"] == anchor_cue["episodeId"]
                and 0 <= all_cues[range_end + 1]["start"] - end_time <= MAX_MERGE_GAP_SEC
            )
            prev_inc = incomplete_flags[range_start - 1] if has_prev else False
            curr_inc = _cue_looks_incomplete(merged_sentence, merged_units)

        unk_count = merged_res["unknown"]
        if unk_count == 0 or unk_count > max_unknown:
            range_eval_cache[key] = None
            return None
        unique_unk = {
            target_identity(o["lemma"], o["reading"])
            for o in merged_res["occurrences"]
            if not o["learned"]
        }
        d_val = difficulty_score(unk_count, len(unique_unk))
        q_info = _cached_quality(
            quality_bundle,
            merged_sentence,
            merged_units,
            has_prev_close=has_prev,
            has_next_close=has_next,
            prev_incomplete=prev_inc,
            curr_incomplete=curr_inc,
            dirty_flag=quality_dirty,
        )
        evaluated = {
            "rangeStart": range_start,
            "rangeEnd": range_end,
            "spanLength": range_end - range_start + 1,
            "sentence": merged_sentence,
            "sentenceStripped": merged_sentence.strip(),
            "start": round(float(start_time), 3),
            "end": round(float(end_time), 3),
            "unknownCount": unk_count,
            "uniqueUnknownCount": len(unique_unk),
            "knownCount": merged_res["known"],
            "totalUnits": merged_res["total"],
            "D": round(d_val, 2),
            "dRaw": d_val,
            "Q": q_info["Q"],
            "quality": {
                "L": q_info["L"],
                "C": q_info["C"],
                "I": q_info["I"],
                "T": q_info["T"],
                "G": q_info["G"],
            },
            "reasons": q_info["reasons"],
        }
        range_eval_cache[key] = evaluated
        return evaluated

    recommendations = []
    seen_target_occurrences: set[tuple] = set()

    for idx, (cue, single_res) in enumerate(analyzed):
        check_cancelled()
        if single_res["excludedReason"] or single_res["unknown"] == 0 or single_res["unknown"] > max_unknown:
            continue
        labels = sound_label_ranges(cue["sentence"])
        unknown_occs = [
            occ for occ in single_res["occurrences"]
            if (include_known or occ["status"] == "not_in_anki") and not occ["learned"]
            and not any(left <= occ["start"] and occ["end"] <= right for left, right in labels)
        ]
        if not unknown_occs:
            continue

        # Deduplicate repeated target identities within the same anchor cue
        seen_in_cue: set[str] = set()
        anchor_targets = []
        for occ in unknown_occs:
            tid = target_identity(occ["lemma"], occ["reading"])
            if tid in seen_in_cue:
                continue
            seen_in_cue.add(tid)
            anchor_targets.append((tid, occ))

        variants = _build_range_variants(all_cues, jp_lengths, idx)

        for tid, anchor_occ in anchor_targets:
            word_norm = normalize_key(anchor_occ["lemma"])
            if (cue["episodeId"], word_norm) in pending_keys or (None, word_norm) in pending_keys:
                continue

            occurrence_sig = (cue["episodeId"], idx, tid)
            if occurrence_sig in seen_target_occurrences:
                continue

            c_total = target_counts.get(tid, 1)
            f_series = series_frequency_score(c_total)
            ep_count = len(target_episodes.get(tid, {cue["episodeId"]}))
            positions = target_positions.get(tid, ())
            future_count = len(positions) - bisect.bisect_right(positions, idx)

            if freq_index:
                rank = _lookup_general_rank(freq_index, anchor_occ["lemma"], anchor_occ["reading"])
                if rank is None:
                    f_general = GENERAL_FREQ_UNKNOWN
                    freq_known = False
                else:
                    f_general = general_frequency_score(rank)
                    freq_known = True
            else:
                f_general = None
                freq_known = False

            best = None
            for range_start, range_end in variants:
                ev = _eval_range(range_start, range_end)
                if ev is None:
                    continue
                if (cue["episodeId"], word_norm, ev["sentenceStripped"]) in rejected_pairs:
                    continue

                total = combined_score(ev["dRaw"], ev["Q"], f_series, f_general)
                if best is None or (
                    total > best["scoreRaw"] + 1e-6
                    or (abs(total - best["scoreRaw"]) <= 1e-6 and ev["spanLength"] < best["spanLength"])
                ):
                    anchor_char_offset = sum(utf16_lengths[k] + 1 for k in range(range_start, idx))
                    best = {
                        **ev,
                        "F_series": round(f_series, 2),
                        "F_general": round(f_general, 2) if f_general is not None else None,
                        "generalFrequencyKnown": freq_known,
                        "score": round(total, 1),
                        "scoreRaw": total,
                        "wordStart": anchor_char_offset + anchor_occ["start"],
                        "wordEnd": anchor_char_offset + anchor_occ["end"],
                    }

            if best is None:
                continue
            if best["scoreRaw"] < min_score or best["Q"] < min_q:
                continue

            seen_target_occurrences.add(occurrence_sig)
            rec_id_raw = (
                f"{revision}:{cue.get('trackId','')}:{cue['episodeId']}"
                f":{best['rangeStart']}:{best['rangeEnd']}:{tid}"
            )
            rec_id = hashlib.sha256(rec_id_raw.encode()).hexdigest()[:20]

            reasons = list(best["reasons"])
            if best["unknownCount"] == 1:
                reasons.insert(0, "i_plus_1")
            elif best["uniqueUnknownCount"] == 1:
                reasons.insert(0, "repeated_single_unknown")
            else:
                reasons.insert(0, f"i_plus_{best['unknownCount']}")

            recommendations.append({
                "id": rec_id,
                "episodeId": cue["episodeId"],
                "episode": cue.get("episode", ""),
                "trackId": cue.get("trackId"),
                "targetId": tid,
                "word": anchor_occ["lemma"],
                "surface": anchor_occ["surface"],
                "reading": anchor_occ["reading"],
                "status": anchor_occ["status"],
                "sentence": best["sentence"],
                "start": best["start"],
                "end": best["end"],
                "anchorStart": round(float(cue["start"]), 3),
                "anchorEnd": round(float(cue["end"]), 3),
                "rangeStart": best["rangeStart"],
                "rangeEnd": best["rangeEnd"],
                "wordStart": best["wordStart"],
                "wordEnd": best["wordEnd"],
                "unknownCount": best["unknownCount"],
                "uniqueUnknownCount": best["uniqueUnknownCount"],
                "seriesCount": c_total,
                "episodeCount": ep_count,
                "futureOccurrences": future_count,
                "D": best["D"],
                "Q": best["Q"],
                "quality": best["quality"],
                "F_series": best["F_series"],
                "F_general": best["F_general"],
                "generalFrequencyKnown": best["generalFrequencyKnown"],
                "score": best["score"],
                "reasons": list(dict.fromkeys(reasons)),
            })

    if quality_dirty[0]:
        _save_quality_cache_bundle(settings, q_scope_key, quality_bundle)

    # Stable deterministic sort
    recommendations.sort(
        key=lambda r: (-r["score"], -r["Q"], -r["seriesCount"], r["episodeId"], r["start"], r["targetId"])
    )

    groups = _group_recommendations(recommendations, max_examples)
    return {
        "heuristicsVersion": HEURISTICS_VERSION,
        "generalFrequencySource": freq_meta,
        "analyzedEpisodeCount": len({cue["episodeId"] for cue, result in analyzed if result["total"]}),
        "totalRecommendations": len(recommendations),
        "uniqueTargets": len(groups),
        "recommendations": recommendations,
        "groups": groups,
    }


def _group_recommendations(recommendations, max_examples):
    # Group by target identity: best example + alternatives
    grouped: dict[str, dict] = {}
    for rec in recommendations:
        tid = rec["targetId"]
        entry = grouped.get(tid)
        if entry is None:
            grouped[tid] = {
                "targetId": tid,
                "word": rec["word"],
                "reading": rec["reading"],
                "seriesCount": rec["seriesCount"],
                "episodeCount": rec["episodeCount"],
                "best": rec,
                "alternatives": [],
            }
        elif len(entry["alternatives"]) < max_examples:
            entry["alternatives"].append(rec)

    return list(grouped.values())


def tools_recommendation_filters(payload):
    options = {
        "min_score": payload.get("minScore", 0.0),
        "min_q": payload.get("minQ", 0.0),
        "max_unknown": payload.get("maxUnknown", 5),
        "min_frequency": payload.get("minFrequency", 1),
    }
    if any(type(options[k]) not in (int, float) or not 0 <= options[k] <= 100 for k in ("min_score", "min_q")):
        raise VocabularyReportError("Invalid score filters")
    if type(options["max_unknown"]) is not int or options["max_unknown"] not in (1, 2, 3, 5):
        raise VocabularyReportError("Invalid unknown word limit")
    if type(options["min_frequency"]) is not int or options["min_frequency"] < 1:
        raise VocabularyReportError("Invalid frequency")
    return options


class StaleRecommendationsError(VocabularyReportError):
    def __init__(self):
        super().__init__("Recommendations are stale; refresh before simulation")


def _project_result(base, mode, max_examples, min_score, min_q, max_unknown, min_frequency):
    if mode != "tools":
        return base
    # Compare the same rounded, serialized scores and order the UI sees.
    recommendations = [
        rec for rec in base["recommendations"]
        if rec["score"] >= (0 if min_score is None else min_score)
        and rec["Q"] >= (0 if min_q is None else min_q)
        and rec["unknownCount"] <= (5 if max_unknown is None else max_unknown)
        and rec["seriesCount"] >= min_frequency
    ]
    groups = _group_recommendations(recommendations, max_examples)
    return {**base, "groups": groups, "recommendations": recommendations,
            "uniqueTargets": len(groups), "totalRecommendations": len(recommendations)}


# Filter edits can arrive while a cold ranking is running for the same scope.
_tools_cache_locks = [Lock() for _ in range(16)]


def _result_cache_path(settings, series_id, eligible, mode, max_examples, min_score, min_q, max_unknown, include_known):
    if mode == "tools":
        options = (series_id, sorted(eligible), "tools-ranked-v1", include_known)
    else:
        options = (series_id, sorted(eligible), mode, max_examples,
                   PLAYER_MIN_SCORE if min_score is None else min_score,
                   PLAYER_MIN_Q if min_q is None else min_q,
                   2 if max_unknown is None else max_unknown, include_known)
    key = hashlib.sha256(json.dumps(options).encode()).hexdigest()
    return settings.data_dir / "recommendation-result-cache" / f"{key}.json"


def _read_result_cache(cache, revision, series_id, mode):
    try:
        base = json.loads(cache.read_text(encoding="utf-8"))
    except (OSError, ValueError, UnicodeError):
        return None
    if (not isinstance(base, dict) or base.get("ok") is not True
            or base.get("seriesId") != series_id or base.get("revision") != revision
            or not isinstance(base.get("recommendations"), list)):
        return None
    if mode == "tools":
        if not all(
            isinstance(rec, dict)
            and all(type(rec.get(k)) in (int, float) for k in ("score", "Q"))
            and all(type(rec.get(k)) is int for k in ("unknownCount", "seriesCount", "episodeCount"))
            and all(isinstance(rec.get(k), str) for k in ("targetId", "word", "reading"))
            for rec in base["recommendations"]
        ):
            return None
    elif not isinstance(base.get("groups"), list):
        return None
    return base


def cached_recommendations_result(settings, series_id, *, episode_ids=None, mode="tools",
                                  max_examples=3, min_score=None, min_q=None,
                                  max_unknown=None, min_frequency=1, include_known=False):
    """Return a completed recommendations snapshot only for matching source inputs."""
    _, eligible, files = _recommendation_sources(settings, series_id, episode_ids)
    cache = _result_cache_path(settings, series_id, eligible, mode, max_examples,
                               min_score, min_q, max_unknown, include_known)
    if not cache.is_file():
        return None
    context = load_context(settings, series_id, eligible, files)
    words = context.words
    _, freq_meta = _load_general_frequency(settings)
    cand_sig = _candidates_signature(settings.library_db_path)
    ignored_names = context.names
    revision = _recommendation_revision(eligible, files, words, freq_meta, [cand_sig, ignored_names])
    base = _read_result_cache(cache, revision, series_id, mode)
    if base is not None:
        result = _project_result(base, mode, max_examples, min_score, min_q, max_unknown, min_frequency)
        return {**result, **context.scope_metadata, "cached": True}
    return None


def collect_recommendations(
    settings: Settings,
    series_id: int,
    *,
    episode_ids: list[int] | None = None,
    mode: str = "tools",
    max_examples: int = 3,
    min_score: float | None = None,
    min_q: float | None = None,
    max_unknown: int | None = None,
    include_known: bool = False,
    min_frequency: int = 1,
    expected_revision: str | None = None,
    source_context=None,
) -> dict:
    if source_context is None:
        series, eligible, files = _recommendation_sources(settings, series_id, episode_ids)
        context = load_context(settings, series_id, eligible, files)
    else:
        series, context = source_context
        eligible, files = context.eligible, context.files
    words = context.words
    freq_index, freq_meta = _load_general_frequency(settings)
    cand_sig = _candidates_signature(settings.library_db_path)
    ignored_names = context.names
    revision = _recommendation_revision(eligible, files, words, freq_meta, [cand_sig, ignored_names])

    if expected_revision is not None and revision != expected_revision:
        raise StaleRecommendationsError()

    if mode == "player":
        eff_min_score = PLAYER_MIN_SCORE if min_score is None else min_score
        eff_min_q = PLAYER_MIN_Q if min_q is None else min_q
        eff_max_unknown = 2 if max_unknown is None else max_unknown
    else:
        eff_min_score, eff_min_q, eff_max_unknown = 0.0, 0.0, 5

    cache = _result_cache_path(settings, series_id, eligible, mode, max_examples,
                               min_score, min_q, max_unknown, include_known)
    lock = _tools_cache_locks[hash(cache) % len(_tools_cache_locks)] if mode == "tools" else contextlib.nullcontext()
    with lock:
        check_cancelled()
        base = _read_result_cache(cache, revision, series_id, mode)
        if base is not None:
            result = _project_result(base, mode, max_examples, min_score, min_q, max_unknown, min_frequency)
            return {**result, **context.scope_metadata, "cached": True}

        pending_keys, rejected_pairs = _candidate_filters(settings.library_db_path)
        track_by_episode = {item["episodeId"]: item.get("trackId") for item in files}
        raw_cues = [{**row, "trackId": track_by_episode.get(row["episodeId"])}
                    for row in context.cues()]

        result = rank_cues(
            raw_cues,
            *words,
            settings=settings,
            freq_index=freq_index,
            freq_meta=freq_meta,
            pending_keys=pending_keys,
            rejected_pairs=rejected_pairs,
            revision=revision,
            max_examples=0 if mode == "tools" else max_examples,
            min_score=eff_min_score,
            min_q=eff_min_q,
            max_unknown=eff_max_unknown,
            include_known=include_known,
            ignored_names=ignored_names,
            analyze=reuse_analysis,
        )
        if mode == "player":
            # Default Player filter: i+1, or i+2 with 1 unique unknown word
            filtered = [
                r for r in result["recommendations"]
                if r["unknownCount"] == 1 or (r["unknownCount"] == 2 and r["uniqueUnknownCount"] == 1)
            ]
            result["recommendations"] = filtered
            result["totalRecommendations"] = len(filtered)

        if mode == "tools":
            result.pop("groups", None)

        response = {
            "ok": True,
            "seriesId": series_id,
            "title": series["title"],
            **context.scope_metadata,
            "revision": revision,
            **result,
        }
        if revision != recommendations_revision(settings, series_id, episode_ids)["revision"]:
            raise VocabularyReportError("Subtitles or vocabulary changed during analysis; refresh recommendations")
        with contextlib.suppress(OSError):
            write_json_atomic(cache, response, compact=True)
        projected = _project_result(response, mode, max_examples, min_score, min_q, max_unknown, min_frequency)
        return {**projected, "cached": False}


def recommendations_revision(
    settings: Settings,
    series_id: int,
    episode_ids: list[int] | None = None,
) -> dict:
    _, eligible, files = _recommendation_sources(settings, series_id, episode_ids)
    context = load_context(settings, series_id, eligible, files)
    words = context.words
    _, freq_meta = _load_general_frequency(settings)
    cand_sig = _candidates_signature(settings.library_db_path)
    return {
        "ok": True,
        "revision": _recommendation_revision(
            eligible, files, words, freq_meta, [cand_sig, context.names],
        ),
    }


def collect_episode_recommendations(
    settings: Settings,
    episode_id: int,
    *,
    min_score: float = PLAYER_MIN_SCORE,
    min_q: float = PLAYER_MIN_Q,
    max_unknown: int = 2,
) -> dict:
    series_id = episode_series_id(settings.library_db_path, episode_id)
    if series_id is None:
        raise VocabularyReportError("Episode not found")
    result = collect_recommendations(settings, series_id)
    recommendations = [rec for rec in result["recommendations"]
                       if rec["episodeId"] == episode_id and rec["score"] >= min_score
                       and rec["Q"] >= min_q and rec["unknownCount"] <= max_unknown
                       and (rec["unknownCount"] == 1 or
                            (rec["unknownCount"] == 2 and rec["uniqueUnknownCount"] == 1))]
    return {**result, "recommendations": recommendations, "groups": [],
            "totalRecommendations": len(recommendations),
            "uniqueTargets": len({rec["targetId"] for rec in recommendations})}
