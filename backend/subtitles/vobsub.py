import re
from pathlib import Path


def has_pair(index: Path) -> bool:
    data = index.with_suffix(".sub")
    return data.is_file() and not data.is_symlink() and data.stat().st_size > 0


def is_japanese_vobsub(index: Path) -> bool:
    if not has_pair(index) or index.stat().st_size > 4 * 1024 * 1024:
        return False
    header = index.read_text(encoding="utf-8-sig", errors="replace")
    return header.startswith("# VobSub") and bool(
        re.search(r"^id:\s*(ja|jpn|jap),\s*index:\s*\d+", header, re.I | re.M)
    )
