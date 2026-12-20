"""Reading-specific Anki statuses. Known Basic remains spelling-wide."""
import re

from backend.services.anki_word_model import STATUS_PRIORITY as RANK
from backend.text_processing import normalize_key, strip_html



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
    return {reading: info["status"]} if reading and RANK.get(info.get("status"), 0) else {}


def merge_reading(info, fields, status):
    readings = reading_statuses(info)
    reading = note_reading(fields)
    if reading and RANK.get(status, 0) > RANK.get(readings.get(reading), 0):
        readings[reading] = status
    return {"readingStatuses": readings} if readings else {}


def vocabulary_index(words, basic):
    statuses, readings = {}, {}
    for word, info in words.items():
        key = normalize_key(word)
        if not key or not isinstance(info, dict):
            continue
        status = info.get("status")
        if RANK.get(status, 0) > RANK.get(statuses.get(key), 0):
            statuses[key] = status
        for reading, value in reading_statuses(info).items():
            choices = readings.setdefault(key, {})
            if RANK.get(value, 0) > RANK.get(choices.get(reading), 0):
                choices[reading] = value
    for word in basic:
        key = normalize_key(word)
        statuses[key] = "known_basic"
        readings.pop(key, None)
    return statuses, readings


def card_reading(unit, key=None):
    if key in unit.get("equivalents", []) and unit.get("equivalentReading"):
        return normalize_key(unit["equivalentReading"])
    if unit.get("reading") and (unit["surface"] == unit.get("lemma") or unit["pos"][0] == "名詞"):
        return normalize_key(unit["reading"])
    return ""


def resolve_status(unit, key, statuses, readings):
    choices = readings.get(key)
    if choices and (reading := card_reading(unit, key)):
        return choices.get(reading)
    return statuses.get(key)
