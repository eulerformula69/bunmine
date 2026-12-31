"""Network boundary for the single-user player. Never trust proxy headers."""

from ipaddress import ip_address, ip_network
from urllib.parse import urlsplit

from flask import g, request

from backend.api_response import error_response
from backend.settings import current_settings

PRIVATE_NETWORKS = tuple(map(ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "fc00::/7")))

FRAGMENT_ENDPOINTS = {
    "media.asr_prewarm", "media.asr_fragment", "media.fragment_audio", "media.fragment_waveform",
}
PLAYER_ENDPOINTS = {
    "library_series.library_series_list", "library_series.library_series_detail",
    "library_episode.library_series_episode_playback", "library_episode.library_episode_playback",
    "library_episode.library_episode_progress", "library_episode.library_episode_completed",
    "library_file.serve_library_file", "library_cover.library_series_cover",
    "library_file.playback_streams", "library_file.prepare_remux", "library_file.serve_remux",
    "japanese.analyze_texts", "scenes.list_scenes", "scenes.save_scene", "scenes.mark_scene",
}


def check_access():
    try:
        peer = ip_address(request.remote_addr or "")
        host = urlsplit(request.host_url).hostname
    except ValueError:
        return error_response("Invalid client address", 403)
    peer = getattr(peer, "ipv4_mapped", None) or peer
    if not peer.is_loopback and not any(peer in network for network in PRIVATE_NETWORKS):
        return error_response("Private network required", 403)

    origin = request.headers.get("Origin")
    if origin is not None and origin not in (request.host_url.rstrip("/"), current_settings().allowed_origin):
        return error_response("Untrusted origin", 403)
    if not origin and request.headers.get("Sec-Fetch-Site") == "cross-site" and request.method not in ("GET", "HEAD"):
        return error_response("Cross-site write blocked", 403)

    g.lan = not (peer.is_loopback and host in {"localhost", "127.0.0.1", "::1"})
    if not g.lan:
        return None
    if request.method in ("GET", "HEAD") and (
        request.blueprint == "static" or request.endpoint in {"static", "player_settings.player_settings"}
    ):
        return None
    if request.endpoint in FRAGMENT_ENDPOINTS:
        data = request.get_json(silent=True)
        if isinstance(data, dict) and type(data.get("videoFileId")) is int and "filename" not in data:
            return None
    if request.endpoint not in PLAYER_ENDPOINTS:
        return error_response("Open Bunmine on the server computer using localhost", 403, "DESKTOP_ONLY")
    return None
