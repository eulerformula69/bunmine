"""Bookmarks for later fragment review. Never create notes or candidates here."""
import json
import re
import subprocess

from flask import Blueprint, request

from backend.repositories.connection import get_db
from backend.services.fragment_service import resolve_fragment
from backend.services.video_service import resolve_media_file
from backend.settings import current_settings

scene_bp = Blueprint("scenes", __name__, url_prefix="/api/scenes")


def replay(conn, key, payload):
    row = conn.execute("SELECT request_json FROM scenes WHERE id=?", (key,)).fetchone()
    if row:
        if row["request_json"] != payload:
            return {"error": "Идентификатор уже занят другой сценой"}, 409
        return {"id": key}, 200
    return None


@scene_bp.post("")
def save_scene():
    settings = current_settings()
    if not request.content_length or request.content_length > 24000:
        return {"error": "Неверный размер сцены"}, 400
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return {"error": "Нужна сцена"}, 400
    key, file_id = data.get("id"), data.get("videoFileId")
    start, end = data.get("startMs"), data.get("endMs")
    text = data.get("text", "")
    if not (
        isinstance(key, str) and re.fullmatch("[a-f0-9]{32}", key)
        and all(type(n) is int and 0 <= n < 2**53 for n in (file_id, start, end))
        and 250 <= end - start <= 15000
        and isinstance(text, str) and len(text) <= 4000
        and isinstance(data.get("sourceVersion"), str)
    ):
        return {"error": "Проверьте источник и границы сцены"}, 400
    payload = json.dumps(data, sort_keys=True, ensure_ascii=False)
    with get_db(settings.library_db_path) as conn:
        existing = replay(conn, key, payload)
        if existing:
            return existing
    path, info, error = resolve_media_file(file_id, settings)
    if error or not info["episode_id"] or info["file_type"] != "video":
        return {"error": "Видео недоступно"}, 404
    try:
        _, clip = resolve_fragment({**data, "start": start / 1000, "end": end / 1000}, settings)
    except ValueError as exc:
        return {"error": str(exc)}, 409
    except (OSError, subprocess.SubprocessError):
        return {"error": "Не удалось проверить дорожки"}, 503

    with get_db(settings.library_db_path, immediate=True) as conn:
        existing = replay(conn, key, payload)
        if existing:
            return existing
        conn.execute(
            """INSERT INTO scenes
               (id,file_id,episode_id,label,version,track,start_ms,end_ms,transcript,request_json)
               VALUES (?,?,?,?,?,?,?,?,?,?)""",
            (key, file_id, info["episode_id"], path.name, clip["sourceVersion"],
             clip.get("trackIndex"), start, end, text, payload),
        )
    return {"id": key}, 201


@scene_bp.get("")
def list_scenes():
    with get_db(current_settings().library_db_path) as conn:
        rows = conn.execute(
            """SELECT id, file_id AS videoFileId, episode_id AS episodeId, label,
                      version AS sourceVersion, track AS trackIndex, start_ms AS startMs,
                      end_ms AS endMs, transcript AS text, done
               FROM scenes ORDER BY done, rowid DESC"""
        ).fetchall()
    return {"items": [dict(row) for row in rows]}


@scene_bp.put("/<key>")
def mark_scene(key):
    data = request.get_json(silent=True)
    if not isinstance(data, dict) or type(data.get("done")) is not bool:
        return {"error": "Укажите состояние сцены"}, 400
    with get_db(current_settings().library_db_path, immediate=True) as conn:
        if not conn.execute("UPDATE scenes SET done=? WHERE id=?", (data["done"], key)).rowcount:
            return {"error": "Сцена не найдена"}, 404
    return {"id": key, "done": data["done"]}
