from io import BytesIO
from datetime import date
from urllib.parse import parse_qs, urlsplit

import pytest
from openpyxl import load_workbook

from backend.services.vocabulary_report_model import build_report_rows, is_non_lexical_token, pick_sentence, plain_anki_text
from backend.services.vocabulary_report_service import safe_report_filename
from backend.services.vocabulary_report_service import VocabularyReportError
from backend.services.vocabulary_report_workbook import SUMMARY_HEADERS, create_workbook
from backend.app import create_app
from backend.routes import vocabulary_report_routes


@pytest.mark.parametrize(("title", "has_second_adaptation", "expected"), [
    ("Kanon", False, {"status": "ok", "difficulty": 1.24, "uniqueWords": 5000, "speechSpeed": 250}),
    ("Kanon S01", False, {"status": "ok", "difficulty": 1.24, "uniqueWords": 5000, "speechSpeed": 250}),
    ("Kanon S02", False, {"status": "not_found"}),
    ("Kanon", True, {"status": "not_found"}),
    ("Kanon (2006)", True, {"status": "ok", "difficulty": 1.24, "uniqueWords": 5000, "speechSpeed": 250}),
])
def test_jiten_matches_year_qualified_anime(monkeypatch, title, has_second_adaptation, expected):
    remake = {
        "deckId": 49607, "mediaType": 1, "englishTitle": "Kanon (2006)",
        "difficulty": 1, "difficultyRaw": 1.24, "uniqueWordCount": 5000, "speechSpeed": 250,
    }
    rows = [
        {"mediaType": 1, "romajiTitle": "Magical Star Kanon 100%"},
        {"mediaType": 9, "englishTitle": "Kanon (1999)"},
        remake,
    ]
    if has_second_adaptation:
        rows.append({"mediaType": 1, "englishTitle": "Kanon (2002)"})

    def get_json(url, **options):
        if "/get-media-decks?" in url:
            params = parse_qs(urlsplit(url).query)
            assert params["mediaType"] == ["1"]
            return {"data": rows if params["titleFilter"][0] in {"Kanon", "Kanon (2006)"} else []}
        assert url.endswith("/49607/detail")
        return {"data": {"mainDeck": remake}}

    monkeypatch.setattr(vocabulary_report_routes, "get_json", get_json)
    monkeypatch.setattr(vocabulary_report_routes, "_jiten_cache", {})
    response = create_app(initialize=False).test_client().get("/library/jiten", query_string={"title": title})
    assert response.status_code == 200
    assert response.json == {"ok": True, **expected}


def sample_cues():
    return [
        {"episodeId": 1, "episode": "Episode 1", "start": 1.0, "end": 2.0, "sentence": "猫を見た", "tokens": [
            {"surface": "見", "basic": "見る", "reading": "ミ", "pos": "動詞", "position": 3, "candidates": ["見", "見る"]}]},
        {"episodeId": 2, "episode": "Episode 2", "start": 3.0, "end": 4.0, "sentence": "猫を見る", "tokens": [
            {"surface": "見る", "basic": "見る", "reading": "ミル", "pos": "動詞", "position": 3, "candidates": ["見る"]}]},
    ]


def test_aggregation_status_filter_and_first_occurrence():
    summary, occurrences, totals = build_report_rows("Show", sample_cues(), {"見る": {"status": "new"}}, set(), {"new"})
    assert len(summary) == 1 and summary[0]["count"] == 2
    assert len(summary[0]["episodes"]) == 2 and summary[0]["sentence"] == "猫を見た"
    assert len(occurrences) == 2 and totals["new"] == 2
    assert build_report_rows("Show", sample_cues(), {"見る": {"status": "mature"}}, set(), {"new"})[1] == []


def test_unknown_known_basic_and_all_anki_statuses():
    token = sample_cues()[:1]
    for status in ["new", "learning", "young", "mature", "suspended"]:
        assert build_report_rows("S", token, {"見る": {"status": status}}, set(), {status})[1][0]["status"] == status
    assert build_report_rows("S", token, {}, set(), {"not_in_anki"})[1][0]["status"] == "not_in_anki"
    assert build_report_rows("S", token, {}, {"見る"}, {"known_basic"})[1][0]["status"] == "known_basic"


def test_anki_sentence_selection_and_html_cleanup():
    fields = {"Sentence": {"value": ""}, "Example": {"value": "<b>日本語&amp;</b>[sound:x.mp3]"}}
    assert pick_sentence(fields, ["Sentence", "Example"]) == "日本語&"
    assert pick_sentence({}, ["Sentence"]) == ""
    assert plain_anki_text("<div>A<br>B</div>") == "A B"


def test_valid_workbook_selected_sheets_and_headers():
    summary, occurrences, totals = build_report_rows("Show", sample_cues(), {"見る": {"status": "new"}}, set(), {"new"})
    stream = create_workbook(summary, occurrences, totals, {"summary": True, "occurrences": False, "statistics": True})
    workbook = load_workbook(BytesIO(stream.getvalue()))
    assert workbook.sheetnames == ["Vocabulary Summary", "Statistics"]
    assert [cell.value for cell in workbook["Vocabulary Summary"][1]] == SUMMARY_HEADERS
    assert workbook["Vocabulary Summary"].freeze_panes == "A2"


def test_safe_filename():
    filename = safe_report_filename('Frieren: <Season>/1')
    assert filename.endswith(f"_vocabulary_report_{date.today().isoformat()}.xlsx")
    assert not any(character in filename for character in '<>:"/\\|?*')


def test_download_endpoint_xlsx_mime_and_cleanup(monkeypatch, tmp_path, temporary_settings):
    report = tmp_path / "report.xlsx"; report.write_bytes(b"xlsx")
    monkeypatch.setattr("backend.routes.vocabulary_report_routes.get_job", lambda _job_id: {
        "kind": "vocabulary-report", "status": "completed", "result": {"path": str(report), "filename": "report.xlsx"}})
    client = create_app(settings=temporary_settings, initialize=False).test_client()
    response = client.get("/library/vocabulary-report/job/download")
    assert response.status_code == 200
    assert response.mimetype == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    response.close()
    assert not report.exists()


@pytest.mark.parametrize(("extension", "source"), [
    ("srt", "1\n00:00:01,000 --> 00:00:02,000\n<b>ねこ</b>\n"),
    ("vtt", "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<b>ねこ</b>\n"),
    ("ass", "[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
            "Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\i1}ねこ\n"),
])
def test_report_reads_japanese_subtitles_and_writes_normalized_anki_match(
    extension, source, monkeypatch, tmp_path, temporary_settings
):
    import backend.services.vocabulary_report_service as service

    subtitle = tmp_path / f"字幕.{extension}"
    subtitle.write_text(source, encoding="utf-8-sig")
    monkeypatch.setattr(service, "_series_files", lambda _settings, _id: (
        {"title": "番組"}, [{"episodeId": 1, "episode": "E1", "path": str(subtitle)}]
    ))
    monkeypatch.setattr(service, "read_known_anki_data", lambda _settings: {
        "words": {"ネコ": {"status": "mature"}, "ねこ": {"status": "new"}}
    })
    stream, filename = service.generate_vocabulary_report(
        temporary_settings, 1, {"statuses": ["mature"], "sheets": {"occurrences": True}}
    )
    sheet = load_workbook(stream)["Occurrences"]
    header, row = sheet.values
    result = dict(zip(header, row))
    assert filename.startswith("番組_")
    assert result["Word"] == "ネコ"
    assert result["Surface Form"] == "ねこ"
    assert result["Match Type"] == "exact"
    assert result["Timestamp Start"] == 1
    assert result["Timestamp End"] == 2


def test_empty_subtitles_have_clear_error(monkeypatch, tmp_path, temporary_settings):
    import backend.services.vocabulary_report_service as service

    subtitle = tmp_path / "sub.vtt"
    subtitle.write_text("WEBVTT\n\n00:00:01.000 --> 00:00:02.000\n<b></b>\n", encoding="utf-8")
    monkeypatch.setattr(service, "_series_files", lambda _settings, _id: (
        {"title": "Show"}, [{"episodeId": 1, "episode": "E1", "path": str(subtitle)}]
    ))
    with pytest.raises(VocabularyReportError, match="Subtitles contain no text"):
        service.generate_vocabulary_report(
            temporary_settings, 1, {"statuses": ["new"], "sheets": {"summary": True}}
        )


def test_particles_are_optional_and_disabled_by_default():
    cues = [{"episodeId": 1, "episode": "E1", "start": 0, "end": 1, "sentence": "のから", "tokens": [
        {"surface": "の", "basic": "の", "pos": "名詞", "position": 1, "candidates": ["の"]},
        {"surface": "から", "basic": "から", "pos": "助詞", "position": 2, "candidates": ["から"]},
    ]}]
    assert build_report_rows("S", cues, {}, set(), {"not_in_anki"})[1] == []
    included = build_report_rows("S", cues, {}, set(), {"not_in_anki"}, include_particles=True)[1]
    assert [row["word"] for row in included] == ["の", "から"]


def test_numbers_punctuation_and_special_symbols_are_always_ignored():
    for surface, pos, detail in [
        ("１", "名詞", "数"), ("２", "名詞", "数"), ("♪", "記号", "一般"),
        ("♪〜", "記号", "一般"), ("･", "記号", "一般"), (")）", "記号", "括弧閉"),
        ("!?", "unknown", ""),
    ]:
        assert is_non_lexical_token({"surface": surface, "pos": pos, "posDetail": detail})
        assert is_non_lexical_token({"surface": surface, "pos": pos, "posDetail": detail}, include_particles=True)


def test_auxiliary_and_requested_conversational_forms_are_optional():
    requested_forms = "だ た ない ます う れる さん どう まし あっ お たい っす なん じゃん もの あ たち ぬ ら く ちゃう うい られる おお ええ たく がる おっ ご しまう す では はっ ほら り ま おい".split()
    for surface in requested_forms:
        token = {"surface": surface, "pos": "名詞", "posDetail": "一般"}
        assert is_non_lexical_token(token)
        if surface == "さん":
            assert is_non_lexical_token(token, include_auxiliary_forms=True)
        else:
            assert not is_non_lexical_token(token, include_auxiliary_forms=True)
    auxiliary = {"surface": "だ", "pos": "助動詞", "posDetail": "*"}
    assert is_non_lexical_token(auxiliary)
    assert not is_non_lexical_token(auxiliary, include_auxiliary_forms=True)


def test_auxiliary_toggle_changes_report_rows():
    cues = [{"episodeId": 1, "episode": "E1", "start": 0, "end": 1, "sentence": "だった", "tokens": [
        {"surface": "だ", "basic": "だ", "pos": "助動詞", "position": 1, "candidates": ["だ"]},
        {"surface": "た", "basic": "た", "pos": "助動詞", "position": 2, "candidates": ["た"]},
    ]}]
    assert build_report_rows("S", cues, {}, set(), {"not_in_anki"})[1] == []
    included = build_report_rows("S", cues, {}, set(), {"not_in_anki"}, include_auxiliary_forms=True)[1]
    assert [row["word"] for row in included] == ["だ", "た"]


def test_normalized_auxiliary_form_is_filtered_when_surface_differs():
    cues = [{"episodeId": 1, "episode": "E1", "start": 0, "end": 1, "sentence": "られ", "tokens": [
        {"surface": "られ", "basic": "られる", "pos": "動詞", "position": 1, "candidates": ["られ", "られる"]},
    ]}]
    assert build_report_rows("S", cues, {}, set(), {"not_in_anki"})[1] == []


def test_honorific_suffixes_are_always_filtered():
    forms = ["ちゃん", "さん", "様", "さま", "君", "くん", "先生", "先輩", "氏", "殿"]
    for form in forms:
        token = {"surface": form, "basic": form, "pos": "名詞", "posDetail": "接尾"}
        assert is_non_lexical_token(token)
        assert is_non_lexical_token(token, include_particles=True, include_auxiliary_forms=True)
    cues = [{"episodeId": 1, "episode": "E1", "start": 0, "end": 1, "sentence": "猫ちゃん", "tokens": [
        {"surface": "ちゃん", "basic": "ちゃん", "pos": "名詞", "position": 2, "candidates": ["ちゃん"]},
    ]}]
    assert build_report_rows(
        "S", cues, {}, set(), {"not_in_anki"},
        include_particles=True, include_auxiliary_forms=True,
    )[1] == []

def test_report_uses_context_for_the_same_verb(monkeypatch, tmp_path, temporary_settings):
    import backend.services.vocabulary_report_service as service

    subtitle = tmp_path / "context.srt"
    subtitle.write_text(
        "1\n00:00:01,000 --> 00:00:02,000\nあっ、食べて仕舞った。\n\n"
        "2\n00:00:03,000 --> 00:00:04,000\n本を仕舞った。\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(service, "_series_files", lambda _settings, _id: (
        {"title": "Show"}, [{"episodeId": 1, "episode": "E1", "path": str(subtitle)}]
    ))
    monkeypatch.setattr(service, "read_known_anki_data", lambda _settings: {
        "words": {"仕舞う": {"status": "mature"}, "あっ": {"status": "mature"}}
    })
    stream, _ = service.generate_vocabulary_report(
        temporary_settings, 1, {"statuses": ["mature"], "sheets": {"occurrences": True}}
    )
    header, *rows = load_workbook(stream)["Occurrences"].values
    assert [(row[header.index("Word")], row[header.index("Timestamp Start")]) for row in rows] == [
        ("仕舞う", 3)
    ]

@pytest.mark.parametrize("with_grammar", [False, True])
def test_export_filters_contextual_grammar_and_keeps_standalone_nouns(with_grammar, monkeypatch, tmp_path, temporary_settings):
    import backend.services.vocabulary_report_service as service

    subtitle = tmp_path / "grammar.srt"
    subtitle.write_text(
        "1\n00:00:01,000 --> 00:00:02,000\n食べることにする。\n\n"
        "2\n00:00:03,000 --> 00:00:04,000\n不思議なこと。\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(service, "_series_files", lambda _settings, _id: (
        {"title": "Show"}, [{"episodeId": 1, "episode": "E1", "path": str(subtitle)}]
    ))
    monkeypatch.setattr(service, "read_known_anki_data", lambda _settings: {
        "words": {"こと": {"status": "young"}, "する": {"status": "new"}}
    })
    stream, _ = service.generate_vocabulary_report(temporary_settings, 1, {
        "statuses": ["young", "new"], "sheets": {"occurrences": True}, "includeAuxiliaryForms": with_grammar,
    })
    header, *rows = load_workbook(stream)["Occurrences"].values
    expected = [("こと", 1), ("する", 1), ("こと", 3)] if with_grammar else [("こと", 3)]
    assert [(row[header.index("Word")], row[header.index("Timestamp Start")]) for row in rows] == expected


def test_expression_export_and_known_basic_precedence(tmp_path):
    from backend.services.vocabulary_report_service import _analyze_subtitles

    path = tmp_path / "example.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:03,000\n気をつけた。気をつけた。\n", encoding="utf-8")
    files = [{"path": str(path), "episodeId": 1, "episode": "One"}]
    for _ in range(2):
        summary, rows, totals = build_report_rows(
            "Show", _analyze_subtitles(files), {"気をつける": {"status": "new"}},
            {"気をつける"}, {"known_basic", "not_in_anki", "new"},
        )
        assert [(row["word"], row["surface"]) for row in rows] == [("気をつける", "気をつけた")] * 2
        assert totals["known_basic"] == summary[0]["count"] == 2


def test_exports_of_same_series_have_independent_downloads(monkeypatch, tmp_path, temporary_settings):
    jobs = {}

    def start_job(kind, worker):
        job_id = str(len(jobs) + 1)
        job = {"id": job_id, "kind": kind, "status": "completed", "result": worker()}
        jobs[job_id] = job
        return job

    monkeypatch.setattr(vocabulary_report_routes, "start_job", start_job)
    monkeypatch.setattr(vocabulary_report_routes, "get_job", jobs.get)
    monkeypatch.setattr(vocabulary_report_routes.tempfile, "gettempdir", lambda: str(tmp_path))
    monkeypatch.setattr(vocabulary_report_routes, "generate_vocabulary_report",
                        lambda settings, series_id, payload: (
                            BytesIO(payload["statuses"][0].encode()), "same-series.xlsx"))
    client = create_app(settings=temporary_settings, initialize=False).test_client()
    for status in ("new", "mature"):
        response = client.post("/library/series/1/vocabulary-report",
                               json={"statuses": [status], "sheets": {"summary": True}})
        assert response.status_code == 202

    assert jobs["1"]["result"]["path"] != jobs["2"]["result"]["path"]
    for job_id, expected in (("1", b"new"), ("2", b"mature")):
        response = client.get(f"/library/vocabulary-report/{job_id}/download")
        assert response.status_code == 200
        assert response.data == expected
        assert "same-series.xlsx" in response.headers["Content-Disposition"]
        response.close()
    assert not list(tmp_path.glob("bunmine-*.xlsx"))
