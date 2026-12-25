"""Count spoken lexical occurrences from complete Sudachi analyses."""
import re
import unicodedata

from backend.services.job_service import check_cancelled
from backend.services.lexical_matching import match_units
from backend.text_processing import normalize_key

HAN = r"㐀-䶿一-鿿豈-﫿\U00020000-\U000323af々〆ヵヶ"
KANA = "ぁ-ゖァ-ヺヽヾゝゞㇰ-ㇿ"
JAPANESE = re.compile(f"[{HAN}{KANA}]")
SPEAKER = re.compile(r"^[\t 　]*[〈《＜<「『【]*[\t 　]*[（(][" + HAN + KANA + r"ー・]{1,16}[）)](?=[\t 　]*\S)", re.M)


def _totals():
    return {"known": 0, "total": 0, "bins": [0] * 6, "excluded": 0,
            "excludedReasons": {"noJapaneseText": 0, "incompleteAnalysis": 0, "noEligibleUnits": 0}}


def _complete(sentence, units):
    encoded = sentence.encode("utf-16-le")
    end = 0
    for unit in units:
        start, stop = unit["start"] * 2, unit["end"] * 2
        if start < end or stop <= start or encoded[start:stop] != unit["surface"].encode("utf-16-le"):
            return False
        if JAPANESE.search(unicodedata.normalize("NFKC", encoded[end:start].decode("utf-16-le"))):
            return False
        if unit["role"] == "uncertain" and JAPANESE.search(unit["surface"]):
            return False
        end = stop
    return not JAPANESE.search(unicodedata.normalize("NFKC", encoded[end:].decode("utf-16-le")))


def _eligible_indices(sentence, units, ignored_names=()):
    ignored_names = set(ignored_names)
    ignored_indices = set()
    if ignored_names:
        max_length = max(map(len, ignored_names))
        for start in range(len(units)):
            surface = ''
            for end in range(start, len(units)):
                if end > start and units[end-1]['end'] != units[end]['start']:
                    break
                surface += units[end]['surface']
                key = normalize_key(surface)
                if len(key) > max_length:
                    break
                if key in ignored_names:
                    ignored_indices.update(range(start, end + 1))
    speakers = [(len(sentence[:m.start()].encode("utf-16-le")) // 2,
                 len(sentence[:m.end()].encode("utf-16-le")) // 2) for m in SPEAKER.finditer(sentence)]
    for i, unit in enumerate(units):
        if i in ignored_indices or unit["role"] != "lexical" or "固有名詞" in unit["pos"]:
            continue
        if normalize_key(unit["surface"]) in ignored_names or normalize_key(unit.get("lemma")) in ignored_names:
            continue
        if any(start <= unit["start"] and unit["end"] <= end for start, end in speakers):
            continue
        surface = unicodedata.normalize("NFKC", unit["surface"])
        if not re.search(f"[{HAN}]", surface) and not re.fullmatch(f"[{KANA}ー]+", surface):
            continue
        yield i


def _occurrence_key(unit, readings):
    surface = unicodedata.normalize("NFKC", unit["surface"])
    key = normalize_key(unit["lemma"] or surface)
    if key in readings and unit["pos"][0] == "名詞" and unit.get("reading"):
        key += f'[{normalize_key(unit["reading"])}]'
    return key


def analyze_cue(sentence, units, statuses, readings, ignored_names=(), *, dependencies=None):
    if not JAPANESE.search(unicodedata.normalize("NFKC", sentence)):
        return {"excludedReason": "noJapaneseText", "occurrences": [], "known": 0, "total": 0, "unknown": 0}
    if not _complete(sentence, units):
        return {"excludedReason": "incompleteAnalysis", "occurrences": [], "known": 0, "total": 0, "unknown": 0}
    matched = match_units(units, statuses, readings, dependencies=dependencies)
    learned = set(matched["learned"])
    status_by_index = {}
    for match in matched["coverage"]:
        for idx in match["coveredUnitIndices"]:
            status_by_index[idx] = match["status"]
    occurrences = []
    for i in _eligible_indices(sentence, units, ignored_names):
        unit = units[i]
        surface = unicodedata.normalize("NFKC", unit["surface"])
        key = _occurrence_key(unit, readings)
        status = status_by_index.get(i, "not_in_anki")
        occurrences.append({
            "index": i,
            "key": key,
            "lemma": unit["lemma"] or surface,
            "reading": unit.get("reading") or "",
            "surface": unit["surface"],
            "start": unit["start"],
            "end": unit["end"],
            "learned": i in learned,
            "status": status,
        })
    if not occurrences:
        return {"excludedReason": "noEligibleUnits", "occurrences": [], "known": 0, "total": 0, "unknown": 0}
    known = sum(1 for item in occurrences if item["learned"])
    total = len(occurrences)
    return {
        "excludedReason": None,
        "occurrences": occurrences,
        "known": known,
        "total": total,
        "unknown": total - known,
    }


def calculate_coverage(cues, statuses, readings, ignored_names=(), *, baseline=None, analyze=analyze_cue):
    total, episodes, unique = _totals(), {}, {}
    for cue in cues:
        check_cancelled()
        episode = episodes.setdefault(cue["episodeId"], {**_totals(), "title": cue["episode"]})
        keys = set() if baseline is not None else None
        result = analyze(cue["sentence"], cue["tokens"], statuses, readings, ignored_names, dependencies=keys)
        if baseline is not None:
            baseline.append((keys, result["known"], result["total"]))
        reason = result["excludedReason"]
        if reason:
            for target in (episode, total):
                target["excluded"] += 1
                target["excludedReasons"][reason] += 1
            continue
        occurrences = result["occurrences"]
        known = result["known"]
        for item in occurrences:
            counts = unique.setdefault(item["key"], {"known": 0, "unknown": 0})
            counts["known" if item["learned"] else "unknown"] += 1
        for target in (episode, total):
            target["total"] += len(occurrences)
            target["known"] += known
            target["bins"][min(5, len(occurrences) - known)] += 1
    return {"total": total, "episodes": list(episodes.items()), "unique": list(unique.items())}
