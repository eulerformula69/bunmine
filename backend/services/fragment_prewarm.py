"""Selective player prewarm. No audio sample, transcription, or secondary model copy."""

import json
import subprocess
from functools import lru_cache

from backend.repositories.connection import get_db
from backend.repositories.playback_repository import subtitle_tracks
from backend.services.fragment_service import warm_model
from backend.services.video_service import resolve_video_path_from_payload


@lru_cache(maxsize=128)
def _embedded_subtitle(path, _source_version):
    # Most browsers do not expose all subtitle streams (especially MKV). Only cache
    # successful probes, keyed by file identity; no media or model objects are cached.
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "s", "-show_entries", "stream=index",
         "-of", "json", str(path)], capture_output=True, check=True, timeout=10,
    )
    streams = json.loads(probe.stdout)["streams"]
    if not isinstance(streams, list):
        raise ValueError("Invalid subtitle probe")
    return bool(streams)


def prewarm_for_source(data, settings):
    path, source, error = resolve_video_path_from_payload(data, settings)
    if error:
        raise ValueError(error[0]["error"])
    if path.suffix.lower() not in settings.allowed_video_extensions:
        raise ValueError("Not a video file")
    stat = path.stat()
    version = f"{stat.st_size}:{stat.st_mtime_ns}"
    if data.get("sourceVersion", version) != version:
        raise ValueError("Source changed")
    if source["source"] == "library":
        with get_db(settings.library_db_path) as conn:
            episode = conn.execute(
                "SELECT episode_id FROM library_files WHERE id = ?", (source["videoFileId"],)
            ).fetchone()
            # Unassociated file: absence of tracks cannot be confirmed.
            has_sidecar = not episode or episode[0] is None or any(subtitle_tracks(conn, episode[0]))
    else:
        has_sidecar = any(path.with_suffix(ext).is_file() for ext in settings.allowed_subtitle_extensions)
    if has_sidecar or _embedded_subtitle(path, version):
        return {"ready": False, "sourceVersion": version}
    # A rewritten/replaced file is a different source; do not renew an old result.
    current = path.stat()
    if (stat.st_size, stat.st_mtime_ns) != (current.st_size, current.st_mtime_ns):
        raise ValueError("Source changed during subtitle probe")
    warm_model()
    return {"ready": True, "sourceVersion": version}
