"""Persistent, series-scoped mining exclusions."""
from backend.services.anki_highlight_store import read_words_file, write_words_file, serialized_store_update
from backend.text_processing import normalize_key


def _path(settings, series_id):
    return settings.data_dir / "series-names" / f"{int(series_id)}.json"


def read_series_names(settings, series_id):
    return sorted({normalize_key(name) for name in read_words_file(_path(settings, series_id))} - {""})


def save_series_names(settings, series_id, names):
    if not isinstance(names, list) or len(names) > 1000 or any(
        not isinstance(name, str) or len(name) > 100 for name in names
    ):
        raise ValueError("Invalid names list")
    normalized = sorted({normalize_key(name) for name in names} - {""})
    return write_words_file(_path(settings, series_id), normalized)


@serialized_store_update
def add_series_name(settings, series_id, name):
    if not isinstance(name, str) or not normalize_key(name) or len(name) > 100:
        raise ValueError("Invalid name")
    names = set(read_series_names(settings, series_id)) | {normalize_key(name)}
    return save_series_names(settings, series_id, sorted(names))
