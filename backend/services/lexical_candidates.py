"""Candidate evidence on Sudachi units. All offsets are UTF-16."""
from backend.text_processing import normalize_key

CHAIN_PARTICLES = {"て", "で", "たら", "ても", "でも", "ば"}
CASES = {"を", "に", "と", "で"}
MAX_PHRASE_TOKENS = 8


def _forms(**values):
    return [{"kind": kind, "key": key} for kind, value in values.items()
            if (key := normalize_key(value)) and key != "*"]


def _predicate(unit):
    return unit["pos"][0] in {"動詞", "形容詞"}


def _tail(unit):
    role = unit["role"]
    pos, detail = unit["pos"][:2]
    return (role == "auxiliary"
            or (role == "particle" and unit["surface"] in CHAIN_PARTICLES)
            or (role == "suffix" and (pos == "動詞" or detail == "動詞的")))


def _nominal(unit):
    return unit["role"] == "suffix" or unit["pos"][0] in {"名詞", "接頭辞", "接頭詞"}


def _case(unit):
    return unit["role"] == "particle" and unit["pos"][1] == "格助詞" and unit["surface"] in CASES


def _basis(units, first, last):
    head, tail = units[first], units[last]
    if tail["role"] == "particle":
        following = units[last + 1] if last + 1 < len(units) else None
        boundary = not following or following["role"] == "nonlexical" or tail["end"] != following["start"]
        if (last == first + 1 and boundary and (head["role"] == "interjection" or head["pos"][0] == "副詞")
                and ("終助詞" in tail["pos"][1] or tail["surface"] == "か")):
            return "discourse"
        return None
    if all(map(_nominal, units[first:last])):
        if _nominal(tail) or (last - first >= 2 and tail["pos"][0] == "動詞" and tail["pos"][5].startswith("連用形")):
            return "compound"
        if tail["role"] == "auxiliary" and tail["lemma"] == "する":
            return "verbal-noun"
    if (last - first >= 2 and tail["role"] == "lexical" and _predicate(tail)
            and _case(units[last - 1]) and all(map(_nominal, units[first:last - 1]))):
        return "case-expression"
    return None


def build_spans(units):
    spans = []
    ends = list(range(len(units)))
    for i in reversed(range(len(units) - 1)):
        if units[i]["end"] == units[i + 1]["start"] and _tail(units[i + 1]):
            ends[i] = ends[i + 1]

    def add(first, last, basis, forms, through):
        if forms:
            spans.append({
                "first": first, "last": last, "start": units[first]["start"], "end": units[last]["end"],
                "basis": basis, "forms": forms,
                "coveredUnitIndices": [i for i in range(first, through + 1) if units[i]["role"] == "lexical"],
            })

    for i, unit in enumerate(units):
        if unit["role"] in {"particle", "nonlexical", "suffix"}:
            continue
        forms = _forms(exact=unit["surface"], lemma=unit["lemma"],
                       normalized=unit["normalized"], variant=unit["variant"])
        equivalents = unit.get("equivalents", [])
        existing = {form["key"] for form in forms}
        forms.extend({"kind": "variant", "key": key} for key in equivalents if key not in existing)
        add(i, i, "word", forms, i)
        if equivalents and forms:
            spans[-1]["equivalentKeys"] = equivalents
        if _predicate(unit) and ends[i] > i:
            full = "".join(part["surface"] for part in units[i:ends[i] + 1])
            add(i, ends[i], "conjugation", forms + _forms(exact=full), i)
            if equivalents:
                spans[-1]["equivalentKeys"] = equivalents

    for first, head in enumerate(units):
        if not (_nominal(head) or head["role"] == "interjection" or head["pos"][0] == "副詞"):
            continue
        prefix = head["surface"]
        for last in range(first + 1, min(len(units), first + MAX_PHRASE_TOKENS)):
            unit = units[last]
            if unit["role"] in {"nonlexical", "grammar"} or units[last - 1]["end"] != unit["start"]:
                break
            if basis := _basis(units, first, last):
                if basis != "case-expression" or unit["surface"] == unit["lemma"]:
                    add(first, last, basis, _forms(exact=prefix + unit["surface"]), last)
                if basis in {"case-expression", "verbal-noun"}:
                    forms = _forms(**{k: prefix + unit[k] for k in ("lemma", "normalized", "variant") if unit[k]})
                    add(first, ends[last] if _predicate(unit) else last, basis, forms, last)
            if not (_case(unit) or _nominal(unit)):
                break
            prefix += unit["surface"]
    return spans
