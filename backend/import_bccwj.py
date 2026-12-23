"""Convert a local NINJAL BCCWJ short-unit frequency table for personal study."""
import argparse
import json
from io import TextIOWrapper
from pathlib import Path
from zipfile import ZipFile

from backend.services.anki_highlight_store import write_json_atomic
from backend.services.mining_recommendation_scoring import target_identity
from backend.settings import load_settings

TABLE = "BCCWJ_frequencylist_suw_ver1_0.tsv"


def read_ranks(stream):
    if stream.readline().split("\t")[:3] != ["rank", "lForm", "lemma"]:
        raise ValueError("Unexpected BCCWJ columns")
    ranks = {}
    for line in stream:
        rank, reading, lemma, _ = line.split("\t", 3)
        if not lemma or not reading or reading == "*":
            continue
        key = target_identity(lemma, reading)
        value = int(rank)
        if value < 1:
            raise ValueError("Invalid rank")
        ranks[key] = min(value, ranks.get(key, value))
    if not ranks:
        raise ValueError("Empty BCCWJ table")
    return ranks


def import_table(archive, directory):
    path = directory / "bccwj-suw.json"
    if any(other != path for other in directory.glob("*.json")):
        raise ValueError("Move the other frequency dictionary before importing BCCWJ")
    with ZipFile(archive) as source, source.open(TABLE) as data, TextIOWrapper(data, "utf-8-sig") as stream:
        ranks = read_ranks(stream)
    payload = {"name": "NINJAL BCCWJ SUW", "version": "1.0", "ranks": ranks}
    if path.exists():
        if json.loads(path.read_bytes()) != payload:
            raise FileExistsError(path)
    else:
        write_json_atomic(path, payload)
    return len(ranks)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    args = parser.parse_args()
    print("Imported ranks:", import_table(args.archive, load_settings().data_dir / "frequency"))
