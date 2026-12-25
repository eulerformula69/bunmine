"""Anki fields shared by storage and vocabulary matching."""
import re

from backend.text_processing import normalize_key, strip_html

STATUS_PRIORITY = {
    "mature": 5,
    "young": 4,
    "learning": 3,
    "new": 2,
    "suspended": 1,
    "unknown": 0,
}


def note_reading(fields):
    if not isinstance(fields, dict):
        return ""
    for name in ("WordReading", "Transliteration", "Reading", "読み方", "読み"):
        field = fields.get(name)
        raw = field.get("value") if isinstance(field, dict) else field
        text = strip_html(raw)
        text = re.sub(r"[一-鿿々ヶ]+\[([ぁ-ヺー]+)\]", r"\1", text)
        kana = normalize_key(re.sub(r"\s+", "", text))
        if re.fullmatch(r"[ぁ-ゖー]+", kana):
            return kana
    return ""


def reading_statuses(info):
    stored = info.get("readingStatuses")
    if isinstance(stored, dict) and stored:
        return dict(stored)
    reading = note_reading(info.get("fields"))
    return {reading: info["status"]} if reading and STATUS_PRIORITY.get(info.get("status"), 0) else {}
