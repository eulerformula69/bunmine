from importlib.metadata import version

from flask import Blueprint, request

from backend.services.lexical_candidates import build_spans
from backend.api_response import error_response, ok_response
from backend.services.japanese_analysis_service import ANALYSIS_VERSION, analysis_units, analyze, dictionary_version

japanese_bp = Blueprint("japanese", __name__)
MAX_TEXTS = 500
MAX_TEXT_LENGTH = 2000


@japanese_bp.post("/japanese/analyze")
def analyze_texts():
    payload = request.get_json(silent=True)
    texts = payload.get("texts") if isinstance(payload, dict) else None
    if not isinstance(texts, list) or not 1 <= len(texts) <= MAX_TEXTS:
        return error_response("Invalid number of texts", 400, "INVALID_TEXTS")
    if any(not isinstance(text, str) or len(text) > MAX_TEXT_LENGTH for text in texts):
        return error_response("Invalid text item", 400, "INVALID_TEXTS")
    if payload.get("includeEvidence") is True:
        items = []
        for text in texts:
            units = analysis_units(text)
            items.append({"text": text, "tokens": units, "evidence": build_spans(units)})
    elif payload.get("morphologyOnly") is True:
        items = [{"text": text, "tokens": analysis_units(text)} for text in texts]
    else:
        items = [{"text": text, **analyze(text)} for text in texts]
    return ok_response({
        "items": items,
        "analysisVersion": ANALYSIS_VERSION,
        "dictionaryVersion": dictionary_version(),
        "tokenizerVersion": version("SudachiPy"),
    })
