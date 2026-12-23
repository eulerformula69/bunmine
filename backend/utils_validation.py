import os
from pathlib import Path

import werkzeug.utils


def is_within(base: Path, target: Path) -> bool:
    try:
        target.resolve().relative_to(base.resolve())
        return True
    except ValueError:
        return False


def safe_uploaded_filename(raw_filename: str, allowed_extensions: set[str]) -> str:
    filename = werkzeug.utils.secure_filename(raw_filename or "")
    if not filename:
        raise ValueError("Некорректное имя файла")

    ext = Path(filename).suffix.lower()
    if ext not in allowed_extensions:
        raise ValueError(f"Неподдерживаемый формат видео: {ext}")
    return filename


def safe_media_name(raw_name: str) -> str:
    name = os.path.basename(raw_name or "")
    if not name or name != raw_name or "\\" in name or "/" in name:
        raise ValueError("Некорректное имя файла")
    return name


def normalize_text(value: str) -> str:
    return " ".join((value or "").strip().split())


def to_float(value, fallback=0.0) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return fallback
