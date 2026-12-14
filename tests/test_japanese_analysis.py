import pytest

from backend.app import create_app
from backend.text_processing import normalize_key


@pytest.fixture
def client(temporary_settings):
    return create_app(settings=temporary_settings, initialize=False).test_client()


def utf16_slice(text, start, end):
    return text.encode("utf-16-le")[2 * start:2 * end].decode("utf-16-le")


def test_japanese_analysis_returns_morphology_and_offsets(client):
    texts = [
        "食べてしまった。", "😀待ってください。", "ありがとう", "ニンジン", "そこにいたんだ",
        "食べさせられたくなかった", "気をつけた", "お疲れ様でした", "机を並べた",
    ]
    first = client.post("/japanese/analyze", json={"texts": texts})
    assert first.status_code == 200
    second = client.post("/japanese/analyze", json={"texts": texts})
    assert second.json == first.json
    items = {item["text"]: item for item in first.json["items"]}

    def longest_span(text, word):
        spans = [span for span in items[text]["spans"] if normalize_key(word) in span["candidates"]]
        span = max(spans, key=lambda span: span["end"] - span["start"], default=None)
        return utf16_slice(text, span["start"], span["end"]) if span else None

    assert items[texts[0]]["tokens"][0]["reading"] == "タベ"
    assert longest_span(texts[0], "食べる") == "食べてしまった"
    assert longest_span(texts[0], "しまう") == "しまった"
    assert longest_span(texts[1], "下さる") == "ください"
    assert longest_span(texts[2], "有難う") == "ありがとう"
    assert longest_span(texts[3], "人参") == "ニンジン"
    assert [token["surface"] for token in items[texts[4]]["tokens"]] == ["そこ", "に", "い", "た", "ん", "だ"]
    assert longest_span(texts[4], "いたむ") is None
    assert longest_span(texts[5], "食べる") == texts[5]
    assert longest_span(texts[6], "気をつける") == texts[6]
    assert longest_span(texts[7], "お疲れ様") == "お疲れ様"
    assert longest_span(texts[8], "並ぶ") is None
    for text, item in items.items():
        for token in item["tokens"]:
            assert utf16_slice(text, token["start"], token["end"]) == token["surface"]


@pytest.mark.parametrize("payload", [[], {"texts": []}, {"texts": [1]}, {"texts": ["x" * 2001]}, {"texts": [""] * 501}])
def test_japanese_analysis_rejects_bad_batches(client, payload):
    response = client.post("/japanese/analyze", json=payload)
    assert response.status_code == 400
    assert response.json["error"]["code"] == "INVALID_TEXTS"

@pytest.mark.parametrize(("text", "expected"), [
    ("今日は学校に行ったよ。", [("今日", "今日"), ("学校", "学校"), ("行っ", "行く")]),
    ("あっ、そうか。", [("そう", "そう")]),
    ("食べて仕舞った。", [("食べ", "食べる")]),
    ("本を仕舞った。", [("本", "本"), ("仕舞っ", "仕舞う")]),
    ("食べてしまった。", [("食べ", "食べる")]),
    ("そうなの？", [("そう", "そう")]),
    ("気をつけた。", [("気", "気"), ("つけ", "つける")]),
    ("足手まとい", [("足手", "足手")]),
    ("ありがとう", []),
    ("食べさせられたくなかった", [("食べ", "食べる")]),
    ("机を並べた", [("机", "机"), ("並べ", "並べる")]),
    ("学校、学校。", [("学校", "学校"), ("学校", "学校")]),
    ("😀待ってください", [("待っ", "待つ")]),
])
def test_morphology_only_classifies_lexical_occurrences(client, text, expected):
    result = client.post("/japanese/analyze", json={"texts": [text], "morphologyOnly": True})
    assert result.status_code == 200
    item = result.json["items"][0]
    assert "spans" not in item
    tokens = item["tokens"]
    assert [(token["surface"], token["lemma"]) for token in tokens if token["role"] == "lexical"] == expected
    for token in tokens:
        assert token["surface"] == utf16_slice(text, token["start"], token["end"])
        assert token["content"] == (token["role"] == "lexical")


def test_functional_roles_distinguish_particles_auxiliaries_and_interjections(client):
    text = "あっ、食べて仕舞った。"
    result = client.post("/japanese/analyze", json={"texts": [text], "morphologyOnly": True})
    assert [(token["surface"], token["role"]) for token in result.json["items"][0]["tokens"]] == [
        ("あっ", "interjection"), ("、", "nonlexical"), ("食べ", "lexical"),
        ("て", "particle"), ("仕舞っ", "auxiliary"), ("た", "auxiliary"), ("。", "nonlexical"),
    ]
