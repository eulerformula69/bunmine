import math


def image_subtitle_cues(data):
    """Read subtitle times in the source video's timeline."""
    mode = data.get("imageSubtitleMode", "all")
    if mode not in ("all", "timed"):
        raise ValueError("Invalid image subtitle mode")
    if mode == "all":
        return None
    cues = data.get("imageSubtitleCues", [])
    if not isinstance(cues, list) or len(cues) > 50000:
        raise ValueError("Invalid image subtitles")
    result = []
    for cue in cues:
        if not isinstance(cue, dict) or not isinstance(cue.get("text"), str):
            raise ValueError("Invalid image subtitle text")
        for key in ("start", "end"):
            value = cue.get(key)
            if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
                raise ValueError("Invalid image subtitle time")
        if cue["end"] <= cue["start"]:
            raise ValueError("Invalid image subtitle interval")
        result.append({"start": cue["start"], "end": cue["end"], "text": cue["text"].strip()})
    return result


def screenshot_subtitle_text(data, time):
    cues = image_subtitle_cues(data)
    if cues is None:
        return data.get("text", "").strip()
    return " ".join(cue["text"] for cue in cues if cue["start"] <= time < cue["end"])


def clip_subtitle_cues(data, start, duration):
    cues = image_subtitle_cues(data)
    if cues is None:
        return [{"start": 0, "end": duration, "text": data.get("text", "").strip()}]
    return [
        {"start": max(0, cue["start"] - start), "end": min(duration, cue["end"] - start), "text": cue["text"]}
        for cue in cues
        if cue["text"] and cue["start"] < start + duration and cue["end"] > start
    ]
