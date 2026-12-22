"""Read the same note fields and sibling cards as notesInfo, without rendering."""


def snapshot(col, notes):
    if not isinstance(notes, list) or not 0 < len(notes) <= 2000 or any(type(n) is not int for n in notes):
        raise ValueError("Expected 1 to 2000 note IDs")
    models, decks, rows = {}, {}, {}
    for offset in range(0, len(notes), 900):
        batch = notes[offset:offset + 900]
        marks = ",".join("?" for _ in batch)
        for nid, mid, fields in col.db.all(
            f"select id, mid, flds from notes where id in ({marks})", *batch
        ):
            if mid not in models:
                models[mid] = [field["name"] for field in col.models.get(mid)["flds"]]
            rows[nid] = [nid, mid, fields.split("\x1f"), []]
        for cid, nid, did, kind, queue, interval in col.db.all(
            f"select id, nid, did, type, queue, ivl from cards where nid in ({marks}) order by ord", *batch
        ):
            if did not in decks:
                decks[did] = col.decks.name(did)
            rows[nid][3].append([cid, decks[did], kind, queue, interval])
    return {"version": 1, "models": models, "notes": [rows[nid] for nid in notes]}
