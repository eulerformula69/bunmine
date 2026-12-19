import pytest

from backend.services.anki_client import extract_words_from_note
from backend.text_processing import normalize_key, split_word_field


@pytest.mark.parametrize(("value", "key"), [
    ("ﾃﾚﾋﾞ", "てれび"), ("サーバー", "さーばー"), ("バレー", "ばれー"), ("バレ", "ばれ"), ("ニンジン", "にんじん"), ("ＡＢＣ", "ABC"),
])
def test_highlight_key_normalization(value, key):
    assert normalize_key(value) == key
    assert normalize_key(key) == key


@pytest.mark.parametrize(("raw", "words"), [
    (" 食[た]べる; 食う、召す<br>[sound:a.mp3]", ["食べる", "食う", "召す"]),
    ("<b>食</b>べる／ご飯（ごはん）| <i>食う</i>, 食べる", ["食べる", "ご飯", "食う"]),
    ("ジャン・ジャック&nbsp;；&lt;b&gt;", ["ジャン・ジャック", "<b>"]),
    ("[sound:a.mp3]", []),
])
def test_split_word_field(raw, words):
    assert split_word_field(raw) == words


def test_extract_words_from_note_splits_before_normalizing():
    note = {"fields": {"Word": {"value": "食[た]べる; 食う"}, "Other": {"value": "食べる<br>召す"}}}
    assert extract_words_from_note(note, ["Word", "Other"], normalize_key) == ["食べる", "食う", "召す"]
