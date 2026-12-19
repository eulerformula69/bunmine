"""Supply real Sudachi units for the browser matching tests."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from backend.services.japanese_analysis_service import analyze

from backend.services.lexical_matching import match_units


def sample(text):
    item = analyze(text)
    keys = sorted({key for span in item["spans"] for key in span["candidates"]})
    statuses = {key: ("young", "new", "mature", "learning", "suspended")[i % 5] for i, key in enumerate(keys)}
    return {"text": text, **item, "statuses": statuses, "result": match_units(item["tokens"], statuses)}


texts = json.loads(sys.stdin.buffer.read())
print(json.dumps([sample(text) for text in texts]))
