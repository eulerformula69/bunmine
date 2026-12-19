import json
from pathlib import Path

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
        assert "content" not in token


def test_functional_roles_distinguish_particles_auxiliaries_and_interjections(client):
    text = "あっ、食べて仕舞った。"
    result = client.post("/japanese/analyze", json={"texts": [text], "morphologyOnly": True})
    assert [(token["surface"], token["role"]) for token in result.json["items"][0]["tokens"]] == [
        ("あっ", "interjection"), ("、", "nonlexical"), ("食べ", "lexical"),
        ("て", "particle"), ("仕舞っ", "auxiliary"), ("た", "auxiliary"), ("。", "nonlexical"),
    ]

@pytest.mark.parametrize(("text", "surface", "role"), [
    ("これが夢だ", "これ", "nominal_function"),
    ("いつだったろう", "いつ", "nominal_function"),
    ("それは何だ", "それ", "nominal_function"),
    ("どこに行く", "どこ", "nominal_function"),
    ("誰が来る", "誰", "nominal_function"),
    ("そう思う", "そう", "lexical"),
    ("雨が降りそうだ", "そう", "grammar"),
    ("本がない", "ない", "lexical"),
    ("食べられない", "ない", "auxiliary"),
    ("机が有る", "有る", "lexical"),
    ("書いてある", "ある", "auxiliary"),
    ("猫が居る", "居る", "lexical"),
    ("見ている", "いる", "auxiliary"),
    ("料理をする", "する", "lexical"),
    ("料理する", "する", "auxiliary"),
    ("医者になる", "なる", "lexical"),
    ("食べることにする", "こと", "grammar"),
    ("食べることになる", "なる", "auxiliary"),
    ("不思議なこと", "こと", "lexical"),
    ("大事なもの", "もの", "lexical"),
    ("昔はよく来たものだ", "もの", "grammar"),
    ("薬を飲むようにする", "よう", "grammar"),
    ("読むんだ", "ん", "particle"),
    ("ん、そうか", "ん", "interjection"),
    ("服を仕舞う", "仕舞う", "lexical"),
    ("食べて仕舞う", "仕舞う", "auxiliary"),
    ("駅に来る", "来る", "lexical"),
    ("持って来る", "来る", "auxiliary"),
    ("駅に行く", "行く", "lexical"),
    ("増えていく", "いく", "auxiliary"),
    ("テレビを見る", "見る", "lexical"),
    ("食べてみる", "みる", "auxiliary"),
    ("机に置く", "置く", "lexical"),
    ("調べておく", "おく", "auxiliary"),
])
def test_contextual_role(client, text, surface, role):
    response = client.post("/japanese/analyze", json={"texts": [text], "morphologyOnly": True})
    tokens = response.json["items"][0]["tokens"]
    assert [token["role"] for token in tokens if token["surface"] == surface] == [role]

def test_comparison_fixture_matches_live_sudachi(client):
    fixture = json.loads((Path(__file__).parent / "fixtures" / "lexical-sudachi.json").read_text(encoding="utf-8"))
    response = client.post("/japanese/analyze", json={
        "texts": [item["text"] for item in fixture], "morphologyOnly": True,
    })
    assert response.status_code == 200
    assert response.json["items"] == fixture


def test_analysis_versions_are_consistent_across_batch_modes(client):
    from importlib.metadata import version

    single = client.post("/japanese/analyze", json={"texts": ["😀叱られた"], "morphologyOnly": True})
    batch = client.post("/japanese/analyze", json={"texts": ["😀叱られた", "雨が降りそうだ"]})
    assert single.status_code == batch.status_code == 200
    assert single.json["analysisVersion"] == batch.json["analysisVersion"]
    assert single.json["dictionaryVersion"] == batch.json["dictionaryVersion"]
    package, digest = single.json["dictionaryVersion"].split(":")
    assert package == version("sudachidict_core")
    assert len(bytes.fromhex(digest)) == 32
    assert single.json["tokenizerVersion"] == batch.json["tokenizerVersion"] == version("SudachiPy")


def test_versioned_expression_evidence(client):
    response = client.post("/japanese/analyze", json={"texts": ["😀気をつけた"], "includeEvidence": True})
    item = response.json["items"][0]
    expression = next(span for span in item["evidence"] if span["basis"] == "case-expression")
    assert utf16_slice(item["text"], expression["start"], expression["end"]) == "気をつけた"
    assert [item["tokens"][i]["surface"] for i in expression["coveredUnitIndices"]] == ["気", "つけ"]
    assert {"key": "気をつける", "kind": "lemma"} in expression["forms"]


def test_normalization_expansion_preserves_original_offsets(client):
    texts = ["😀猫…犬", "‼", "㍿", "猫‥"]
    response = client.post("/japanese/analyze", json={"texts": texts, "includeEvidence": True})
    for item in response.json["items"]:
        assert "".join(token["surface"] for token in item["tokens"]) == item["text"]
        for token in item["tokens"]:
            assert token["end"] > token["start"]
            assert utf16_slice(item["text"], token["start"], token["end"]) == token["surface"]
