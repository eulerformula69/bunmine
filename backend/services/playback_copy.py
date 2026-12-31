"""On-demand MP4 stream copy. Only publish finalized files with stable byte ranges."""

import hashlib
import json
import re
import subprocess
import threading
import time
from pathlib import Path

MAX_BYTES = 8 * 1024**3
TTL = 24 * 3600
_writer = threading.Lock()
_KEY = r"(?:[0-9]{1,6}|silent)-[0-9a-f]{64}"
_INPUT = ["-protocol_whitelist", "file", "-format_whitelist", "matroska,webm,mov,mp4,m4a,3gp,3g2,mj2,avi"]


def version(path):
    stat = path.stat()
    return f"{stat.st_size}:{stat.st_mtime_ns}"


def _probe(path):
    result = subprocess.run(
        [
            "ffprobe", "-v", "error", *_INPUT, "-show_entries",
            "stream=index,codec_type,codec_name,profile,start_time:stream_tags=language:"
            "stream_disposition=default,attached_pic:format=duration,start_time",
            "-of", "json", str(path),
        ],
        capture_output=True, check=True, timeout=15,
    )
    return json.loads(result.stdout)


def describe(path):
    stamp = version(path)
    probe = _probe(path)
    video = next((s for s in probe["streams"]
                  if s["codec_type"] == "video" and not s["disposition"]["attached_pic"]), None)
    if not video:
        raise ValueError("Нет видеопотока")
    tracks = [
        {
            "index": str(s["index"]),
            "codec": s.get("codec_name", "?"),
            "language": s.get("tags", {}).get("language", "und")[:12],
            "default": bool(s["disposition"]["default"]),
        }
        for s in probe["streams"] if s["codec_type"] == "audio"
    ]
    return {
        "sourceVersion": stamp, "container": path.suffix[1:], "video": video.get("codec_name", "?"),
        "profile": video.get("profile", ""), "videoIndex": video["index"], "tracks": tracks,
    }


def _key(path, track, client):
    identity = f"mp4-v1:{path}:{version(path)}:{track}:{client}"
    return f"{track}-{hashlib.sha256(identity.encode()).hexdigest()}"


def cached(root, path, key, client):
    if not re.fullmatch(_KEY, key):
        return None
    target = root / f"{key}.mp4"
    if _key(path, key.partition("-")[0], client) != key or target.is_symlink() or not target.is_file():
        return None
    if target.stat().st_mtime < time.time() - TTL:
        return None
    target.touch(exist_ok=True)
    return target


def _reserve(root: Path, size):
    if size > MAX_BYTES:
        raise ValueError("Файл превышает лимит временного хранилища")
    root.mkdir(exist_ok=True, parents=True)
    owned = (p for p in root.glob("*.mp4") if re.fullmatch(_KEY + r"(?:\.part)?\.mp4", p.name)
             and not p.is_symlink() and p.is_file())
    entries = sorted(owned, key=lambda p: p.stat().st_mtime)
    total = sum(entry.stat().st_size for entry in entries)
    for entry in entries:
        stat = entry.stat()
        if total + size > MAX_BYTES or stat.st_mtime < time.time() - TTL or entry.name.endswith(".part.mp4"):
            try:
                entry.unlink()
            except PermissionError:
                continue  # Windows prevents removing files currently being served.
            total -= stat.st_size
    if total + size > MAX_BYTES:
        raise ValueError("Нет места для временного файла")


def cleanup(root):
    if root.is_dir() and _writer.acquire(blocking=False):
        try:
            _reserve(root, 0)
        finally:
            _writer.release()


def _verify(path, output, indices):
    original, copied = _probe(path), _probe(output)
    if len(copied["streams"]) != len(indices):
        raise ValueError("Изменилось число потоков")
    for index, result in zip(indices, copied["streams"], strict=True):
        source = next(s for s in original["streams"] if s["index"] == index)
        offset = float(source.get("start_time", 0)) - float(original["format"].get("start_time", 0))
        if source["codec_name"] != result["codec_name"] or abs(float(result.get("start_time", 0)) - offset) > 0.1:
            raise ValueError("Не удалось сохранить синхронизацию")
    if abs(float(original["format"]["duration"]) - float(copied["format"]["duration"])) > 1:
        raise ValueError("Изменилась длительность видео")


def prepare(root, path, data, client, timeout):
    with _writer:
        info = describe(path)
        if data.get("sourceVersion") != info["sourceVersion"]:
            raise ValueError("Видео изменилось. Обновите страницу")
        track = data.get("trackIndex", "silent")
        indices = [info["videoIndex"]]
        if info["tracks"]:
            if not any(t["index"] == track for t in info["tracks"]):
                raise ValueError("Выберите аудиодорожку")
            indices.append(int(track))
        elif track != "silent":
            raise ValueError("Нет аудиодорожки")
        key = _key(path, track, client)
        if cached(root, path, key, client):
            return key

        # Reserve a little muxing overhead. The size stop is also checked after finalization.
        limit = int(path.stat().st_size * 1.05) + 2**20
        _reserve(root, limit)
        temp = root / f"{key}.part.mp4"
        args = ["ffmpeg", "-nostdin", "-v", "error", *_INPUT, "-i", str(path)]
        for index in indices:
            args.extend(["-map", f"0:{index}"])
        args.extend(["-map_chapters", "-1", "-map_metadata", "-1", "-c", "copy", "-fs", str(limit), str(temp)])
        try:
            subprocess.run(args, timeout=timeout, capture_output=True, check=True)
            if temp.stat().st_size >= limit or version(path) != info["sourceVersion"]:
                raise ValueError("Видео изменилось или превышен лимит размера")
            _verify(path, temp, indices)
            temp.replace(root / f"{key}.mp4")
            return key
        finally:
            temp.unlink(missing_ok=True)
