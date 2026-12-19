"""Resolve highlights independently from learned lexical occurrences."""
from backend.services.anki_readings import resolve_status
from backend.services.lexical_candidates import build_spans

FORM_RANK = {"exact": 4, "lemma": 3, "normalized": 2, "variant": 1}


def _priority(match):
    basis, kind = match["basis"], match["kind"]
    covered = match["coveredUnitIndices"]
    if basis in {"compound", "case-expression", "verbal-noun"}:
        evidence = 3 if kind in {"exact", "lemma"} else 1
    elif basis == "discourse":
        evidence = 3
    else:
        evidence = 2 if covered else 0
    return (-evidence, -FORM_RANK[kind], match["start"], -len(covered),
            match["key"].encode("utf-16-be"), basis != "conjugation", match["end"], basis)


def match_units(units, statuses, readings=None):
    matches = []
    for span in build_spans(units):
        forms = span.pop("forms")
        for form in forms:
            status = statuses.get(form["key"])
            if span["basis"] == "word" and readings:
                status = resolve_status(units[span["first"]], form["key"], statuses, readings)
            if not status or status == "unknown":
                continue
            match = {**span, **form, "status": status}
            if span["basis"] == "case-expression" and form["kind"] in {"normalized", "variant"}:
                match["coveredUnitIndices"] = []
            matches.append(match)

    coverage = {}
    highlights = []
    for match in sorted(matches, key=_priority):
        indices = tuple(match["coveredUnitIndices"])
        if indices:
            coverage.setdefault(indices, match)
        if not any(match["start"] < other["end"] and match["end"] > other["start"] for other in highlights):
            highlights.append(match)
    learned = {i for indices, match in coverage.items()
               if match["status"] in {"young", "mature", "known_basic"} for i in indices}
    return {"highlights": sorted(highlights, key=lambda match: match["start"]),
            "coverage": list(coverage.values()), "learned": sorted(learned)}
