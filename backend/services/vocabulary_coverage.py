"""Count spoken lexical occurrences from complete Sudachi analyses."""
import re
import unicodedata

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


def _eligible_indices(sentence, units):
    speakers = [(len(sentence[:m.start()].encode("utf-16-le")) // 2,
                 len(sentence[:m.end()].encode("utf-16-le")) // 2) for m in SPEAKER.finditer(sentence)]
    for i, unit in enumerate(units):
        if unit["role"] != "lexical" or ("固有名詞" in unit["pos"] and "人名" in unit["pos"]):
            continue
        if any(start <= unit["start"] and unit["end"] <= end for start, end in speakers):
            continue
        surface = unicodedata.normalize("NFKC", unit["surface"])
        if not re.search(f"[{HAN}]", surface) and not re.fullmatch(f"[{KANA}ー]+", surface):
            continue
        yield i


def _occurrences(sentence, units, statuses, readings):
    learned = set(match_units(units, statuses, readings)["learned"])
    for i in _eligible_indices(sentence, units):
        unit = units[i]
        surface = unicodedata.normalize("NFKC", unit["surface"])
        key = normalize_key(unit["lemma"] or surface)
        if key in readings and unit["pos"][0] == "名詞" and unit.get("reading"):
            key += f'[{normalize_key(unit["reading"])}]'
        yield key, i in learned


def calculate_coverage(cues, statuses, readings):
    total, episodes, unique = _totals(), {}, {}
    for cue in cues:
        episode = episodes.setdefault(cue["episodeId"], {**_totals(), "title": cue["episode"]})
        sentence, units = cue["sentence"], cue["tokens"]
        reason = None
        if not JAPANESE.search(unicodedata.normalize("NFKC", sentence)):
            reason = "noJapaneseText"
        elif not _complete(sentence, units):
            reason = "incompleteAnalysis"
        else:
            occurrences = list(_occurrences(sentence, units, statuses, readings))
            if not occurrences:
                reason = "noEligibleUnits"
        if reason:
            for target in (episode, total):
                target["excluded"] += 1
                target["excludedReasons"][reason] += 1
            continue
        known = sum(learned for _, learned in occurrences)
        for key, learned in occurrences:
            counts = unique.setdefault(key, {"known": 0, "unknown": 0})
            counts["known" if learned else "unknown"] += 1
        for target in (episode, total):
            target["total"] += len(occurrences)
            target["known"] += known
            target["bins"][min(5, len(occurrences) - known)] += 1
    return {"total": total, "episodes": list(episodes.items()), "unique": list(unique.items())}
