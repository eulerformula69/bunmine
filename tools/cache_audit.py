"""Inspect derived files offline. Only old recommendation versions can be purged."""
import argparse
import re
import sqlite3
from contextlib import closing
from pathlib import Path

from backend.services.mining_recommendations import HEURISTICS_VERSION
from backend.services.subtitle_analysis import morphology_filename


def referenced_files(root):
    uri = (root / "library.sqlite3").as_uri() + "?mode=ro"
    names = set()
    missing = 0
    with closing(sqlite3.connect(uri, uri=True)) as db:
        rows = db.execute("SELECT DISTINCT path FROM library_files WHERE file_type='subtitle'")
        for (value,) in rows:
            path = Path(value)
            if path.suffix.lower() in {".idx", ".sub"}:
                continue
            try:
                names.add(morphology_filename(path, path.read_bytes()))
            except OSError:
                missing += 1
    return names, missing


def audit(root, purge=False):
    root = root.resolve(strict=True)
    names, missing = referenced_files(root)
    print(f"Distinct subtitle keys: {len(names)}, unreadable paths: {missing}")
    version = int(HEURISTICS_VERSION.removeprefix("mining-rec-v"))
    for folder in ("coverage-cache", "recommendation-quality-cache", "coverage-result-cache",
                   "preparation-cache", "recommendation-result-cache"):
        directory = root / folder
        if directory.resolve() != directory:
            raise ValueError(f"Refusing redirected cache directory: {folder}")
        count = size = unmatched = obsolete = removed = 0
        for path in directory.glob("*.json"):
            if path.is_symlink() or not path.is_file():
                continue
            length = path.stat().st_size
            count += 1
            size += length
            if folder == "coverage-cache" and path.name not in names:
                unmatched += length
            match = re.fullmatch(r"mining-rec-v([0-9]+)-(?:[a-f0-9]{12}-)?[a-f0-9]{16}\.json", path.name)
            if folder == "recommendation-quality-cache" and match and int(match[1]) < version:
                obsolete += length
                if purge:
                    path.unlink()
                    removed += length
        print(f"{folder}: files={count} bytes={size} unmatched={unmatched} obsolete={obsolete} removed={removed}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, default=Path("data"))
    parser.add_argument("--purge-old-quality", action="store_true")
    args = parser.parse_args()
    audit(args.data, args.purge_old_quality)
