"""Reconstruct an editable Tools candidate from the current subtitle source."""
import json

from backend.repositories.playback_repository import get_episode_playback
from backend.services.candidate_context_service import apply_context
from backend.services.candidate_service import capture_candidate
from backend.services.mining_recommendations import _dedupe_cues, _recommendation_sources
from backend.services.subtitle_analysis import cached_cues


def _selection(rows, rec):
    for start, row in enumerate(rows):
        if row["start"] != rec.get("start"):
            continue
        for end in range(start, min(start + 3, len(rows))):
            if rows[end]["end"] != rec.get("end"):
                continue
            if " ".join(r["sentence"] for r in rows[start:end + 1]) != rec.get("sentence"):
                continue
            for anchor in range(start, end + 1):
                cue = rows[anchor]
                if cue["start"] == rec.get("anchorStart") and cue["end"] == rec.get("anchorEnd"):
                    return start, end, anchor
    raise ValueError("Subtitles changed. Refresh recommendations.")


def recommendation_snapshot(settings, series_id, rec):
    episode_id = rec.get("episodeId")
    if (type(episode_id) is not int or type(rec.get("trackId")) is not int
            or not isinstance(rec.get("id"), str) or not 1 <= len(rec["id"]) <= 128):
        raise ValueError("Invalid episode")
    playback = get_episode_playback(settings.library_db_path, episode_id).get("playback")
    if not playback or playback["seriesId"] != series_id or not playback["videoFileId"]:
        raise ValueError("Video unavailable")
    _, _, files = _recommendation_sources(settings, series_id, [episode_id])
    tracks = [item for item in files if item.get("trackId") == rec.get("trackId")]
    rows = _dedupe_cues(list(cached_cues(settings, tracks)))
    start, end, anchor = _selection(rows, rec)
    path = settings.data_dir / "player-settings.json"
    values = json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
    delay = float(values.get("globalSubDelay") or 0)
    context = {
        "anchor": anchor,
        "cues": [{"start": r["start"], "end": r["end"], "text": r["sentence"]} for r in rows],
        "startOffset": delay + float(values.get("offsetStart") or 0),
        "endOffset": delay + float(values.get("offsetEnd") or 0),
    }
    snapshot = {
        "recommendationId": rec["id"],
        "selectedWord": rec.get("word"),
        "videoPayload": {"videoFileId": playback["videoFileId"]},
        "currentIdx": anchor,
        "targetTime": max(0, rows[anchor]["start"] + context["startOffset"]),
        "imageSubtitleDelay": delay,
        "imageSubtitleText": rec["sentence"],
        "trackIndex": "default",
        "volumeLevel": min(2, max(0, float(values.get("audioVol") or 1))),
        "screenshotMode": values.get("screenshotMode", "start"),
        "fontSize": str(values.get("fontSize", "32")),
        **{key: values.get(key, "") for key in (
            "ankiUrl", "deckName", "sentenceField", "sentenceFuriganaField", "pictureField",
            "audioField", "wordAudioField",
        )},
    }
    return apply_context(snapshot, context, start, end)


def capture_recommendation(settings, series_id, rec):
    return capture_candidate(settings, recommendation_snapshot(settings, series_id, rec))
