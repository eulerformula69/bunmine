import json

from backend.services import vocabulary_context as context
from backend.services.anki_readings import merge_reading, vocabulary_index
from backend.services.japanese_analysis_service import analysis_units
from backend.services.vocabulary_coverage import calculate_coverage
from backend.services import vocabulary_report_service as service


def cue(text):
    return {"episodeId": 1, "episode": "One", "sentence": text, "tokens": analysis_units(text)}


def test_exclusions_and_occurrence_weighting():
    cues = [cue("♪"), {**cue("猫"), "tokens": []}, cue("は"), cue("猫"), cue("猫、犬"), cue("（猫）犬")]
    result = calculate_coverage(cues, {"猫": "mature"}, {})
    total = result["total"]
    assert total["excludedReasons"] == {"noJapaneseText": 1, "incompleteAnalysis": 1, "noEligibleUnits": 1}
    assert total["excluded"] == result["episodes"][0][1]["excluded"] == 3
    assert (total["known"], total["total"], total["bins"]) == (2, 4, [1, 2, 0, 0, 0, 0])
    assert dict(result["unique"])["猫"] == {"known": 2, "unknown": 0}


def test_reading_specific_status_and_basic_override():
    for word, primary, other in [("人気", "にんき", "ひとけ"), ("生物", "せいぶつ", "なまもの")]:
        info = {"status": "mature", "fields": {"WordReading": {"value": f"{word}[{other}]"}}}
        info.update(merge_reading(info, {"Transliteration": primary}, "new"))
        words = {word: info}
        first, second = cue(word), cue(word)
        second["tokens"][0]["reading"] = other
        result = calculate_coverage([first, second], *vocabulary_index(words, []))
        assert result["total"]["bins"][:2] == [1, 1]
        assert len(result["unique"]) == 2
        assert calculate_coverage([first, second], *vocabulary_index(words, [word]))["total"]["known"] == 2


def test_equivalent_spellings_and_homophones():
    words = {
        "ますます": {"status": "new", "readingStatuses": {"ますます": "new"}},
        "益々": {"status": "mature", "readingStatuses": {"ますます": "mature"}},
        "縫いぐるみ": {"status": "mature", "readingStatuses": {"ぬいぐるみ": "mature"}},
        "橋": {"status": "mature", "readingStatuses": {"はし": "mature"}},
    }
    samples = [cue(text) for text in ("ますます", "ぬいぐるみとか？", "橋", "箸")]
    result = calculate_coverage(samples, *vocabulary_index(words, []))
    assert result["total"]["known"] == 3
    assert result["total"]["total"] == 4
    words["縫いぐるみ"]["readingStatuses"] = {"ぬいぐるま": "mature"}
    assert calculate_coverage(samples, *vocabulary_index(words, []))["total"]["known"] == 2


def test_kana_folding_does_not_create_spelling_equivalents():
    words = {word: {"status": "mature", "readingStatuses": {reading: "mature"}}
             for word, reading in [("ホテル", "ほてる"), ("タオル", "たおる"), ("ミス", "みす"),
                                   ("たまたま", "たまたま"), ("キス", "きす"), ("レンジ", "れんじ"),
                                   ("そろう", "そろう")]}
    samples = [cue(text) for text in ("火照る", "手折る", "御簾", "玉玉", "鱚", "櫺子", "疎漏", "掏る")]
    result = calculate_coverage(samples, *vocabulary_index(words, ["する"]))
    assert result["total"]["known"] == 0
    assert result["total"]["total"] == 8


def test_distinct_kanji_retain_their_own_card_status():
    new_words = ["揚げる", "挙げる", "押さえる", "捕まる", "交替", "昇る", "載る", "交ぜる"]
    words = {word: {"status": "new"} for word in new_words}
    words.update({word: {"status": "mature"} for word in ("抑える", "つかまる", "交代", "混ぜる")})
    result = calculate_coverage([cue(word) for word in new_words], *vocabulary_index(words, ["あげる", "上る", "乗る"]))
    assert result["total"]["known"] == 0
    assert result["total"]["total"] == len(new_words)


def test_unambiguous_kana_lemma_variants_and_inflections():
    words = {
        "ごまかす": {"status": "new", "readingStatuses": {"ごまかす": "new"}},
        "誤魔化す": {"status": "mature", "readingStatuses": {"ごまかす": "mature"}},
        "失敗る": {"status": "mature", "readingStatuses": {"しくじる": "mature"}},
        "太々しい": {"status": "mature", "readingStatuses": {"ふてぶてしい": "mature"}},
        "賭ける": {"status": "mature", "readingStatuses": {"かける": "mature"}},
        "かざす": {"status": "mature", "readingStatuses": {"かざす": "mature"}},
        "凍れる": {"status": "mature", "readingStatuses": {"しばれる": "mature"}},
    }
    samples = [cue(text) for text in ("ごまかす", "誤魔化す", "胡麻化す", "ごまかした", "誤魔化した",
                                      "ごまかさない", "しくじる", "ふてぶてしい", "ふてぶてしかった", "掛ける", "翳す",
                                      "しばれる", "しばれた")]
    result = calculate_coverage(samples, *vocabulary_index(words, []))
    assert (result["total"]["known"], result["total"]["total"]) == (9, 13)
    words["誤魔化す"]["readingStatuses"] = {"ごまかし": "mature"}
    assert calculate_coverage([cue("ごまかした")], *vocabulary_index(words, []))["total"]["known"] == 0


def test_series_revision_and_recovery(temporary_settings, tmp_path, monkeypatch):
    path = tmp_path / "episode.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:03,000\n人気\n", encoding="utf-8")
    files = [{"path": str(path), "episodeId": 1, "episode": "One"}]
    monkeypatch.setattr(service, "_coverage_sources", lambda *_: ({"title": "Show"}, {1}, files))
    words = {"人気": {"status": "mature", "fields": {"Reading": "ひとけ"}}}
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: {"words": words})
    first = service.collect_coverage_cues(temporary_settings, 1)
    assert first["total"]["known"] == 0
    assert first["cached"] is False
    assert first == service.collect_coverage_cues(temporary_settings, 1)
    cache, = (temporary_settings.data_dir / "coverage-cache").glob("*.json")
    stamp = cache.stat().st_mtime_ns
    words["人気"]["fields"]["Reading"] = "にんき"
    second = service.collect_coverage_cues(temporary_settings, 1)
    assert second["revision"] != first["revision"]
    assert second["total"]["known"] == 1
    assert cache.stat().st_mtime_ns == stamp
    cache.write_text("{", encoding="utf-8")
    assert service.collect_coverage_cues(temporary_settings, 1) == second


def test_persistent_coverage_result_checks_revision_and_recovers(temporary_settings, tmp_path, monkeypatch):
    path = tmp_path / "episode.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:03,000\n猫\n", encoding="utf-8")
    files = [{"path": str(path), "episodeId": 1, "episode": "One"}]
    monkeypatch.setattr(service, "_coverage_sources", lambda *_: ({"title": "Show"}, [1], files))
    words = {"猫": {"status": "mature"}}
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: {"words": words})
    first = service.collect_coverage_cues(temporary_settings, 1)
    cached = service.cached_coverage_result(temporary_settings, 1)
    assert cached is not None and cached["revision"] == first["revision"]
    assert cached["cached"] is True
    words["猫"]["status"] = "new"
    assert service.cached_coverage_result(temporary_settings, 1) is None
    renewed = service.collect_coverage_cues(temporary_settings, 1)
    assert renewed["revision"] != first["revision"]
    path.write_text("1\n00:00:01,000 --> 00:00:03,000\n猫、犬\n", encoding="utf-8")
    assert service.cached_coverage_result(temporary_settings, 1) is None
    changed_subtitles = service.collect_coverage_cues(temporary_settings, 1)
    assert changed_subtitles["revision"] != renewed["revision"]
    cache = service._coverage_result_path(temporary_settings, 1)
    legacy_payload = {key: value for key, value in changed_subtitles.items() if key != "sourceTracks"}
    cache.write_text(json.dumps(legacy_payload), encoding="utf-8")
    assert service.cached_coverage_result(temporary_settings, 1) is None
    cache.write_text("{", encoding="utf-8")
    assert service.cached_coverage_result(temporary_settings, 1) is None
    assert service.collect_coverage_cues(temporary_settings, 1)["revision"] == changed_subtitles["revision"]


def test_coverage_route_serves_persisted_result_without_job(temporary_settings, tmp_path, monkeypatch):
    from backend.app import create_app
    from backend.routes import vocabulary_report_routes as routes

    path = tmp_path / "episode.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:03,000\n猫\n", encoding="utf-8")
    files = [{"path": str(path), "episodeId": 1, "episode": "One"}]
    monkeypatch.setattr(service, "_coverage_sources", lambda *_: ({"title": "Show"}, [1], files))
    snapshot = {"updatedAt": "2026-12-01T10:00:00+00:00", "words": {"猫": {"status": "new"}}}
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: snapshot)
    service.collect_coverage_cues(temporary_settings, 1)
    monkeypatch.setattr(routes, "start_job", lambda *a, **k: (_ for _ in ()).throw(
        AssertionError("Existing result must not start a worker")))
    client = create_app(temporary_settings, initialize=False).test_client()
    from backend.repositories.library_repository import init_library_db
    from backend.repositories.connection import get_db
    init_library_db(temporary_settings.library_db_path)
    with get_db(temporary_settings.library_db_path) as db:
        db.execute("INSERT INTO series(id, title, normalized_title) VALUES (1, 'Show', 'show')")
    started = client.post("/library/series/1/vocabulary-coverage")
    assert started.status_code == 202
    job = started.json["job"]
    assert job["status"] == "completed" and job["result"]["cached"] is True
    def observations():
        return client.post("/library/series/1/vocabulary-coverage").json["job"]["result"]["history"]
    first = observations()
    check = client.get("/library/series/1/vocabulary-coverage/revision")
    assert check.json["lastObservation"] == first[0]["date"]
    assert first == job["result"]["history"] and len(first) == 1 and first[0]["known"] == 0
    assert check.json["snapshotUpdatedAt"] == job["result"]["snapshotUpdatedAt"] == snapshot["updatedAt"]
    snapshot["updatedAt"] = "2026-12-02T10:00:00+00:00"
    checked_again = client.get("/library/series/1/vocabulary-coverage/revision").json
    refreshed = client.post("/library/series/1/vocabulary-coverage").json["job"]["result"]
    assert checked_again["revision"] == check.json["revision"] == refreshed["revision"]
    assert checked_again["snapshotUpdatedAt"] == refreshed["snapshotUpdatedAt"] == snapshot["updatedAt"]
    assert checked_again["lastObservation"] == first[0]["date"]
    assert refreshed["history"] == first and refreshed["cached"] is True
    snapshot["words"]["猫"]["status"] = "young"
    service.collect_coverage_cues(temporary_settings, 1)
    second = observations()
    assert second[1:] == first and second[0]["known"] == second[0]["total"] == 1
    assert second[0]["source"] == first[0]["source"]
    path.write_text("1\n00:00:01,000 --> 00:00:03,000\n猫と犬\n", encoding="utf-8")
    service.collect_coverage_cues(temporary_settings, 1)
    assert observations()[0]["source"] != first[0]["source"]
    with get_db(temporary_settings.library_db_path) as db:
        db.execute("DELETE FROM series WHERE id=1")
        assert not db.execute("SELECT * FROM coverage_history").fetchall()
    assert client.get(f"/library/jobs/{job['id']}").json["job"]["result"] == job["result"]


def test_ellipsis_does_not_exclude_spoken_words():
    result = calculate_coverage([cue("猫…犬")], {"猫": "young"}, {})
    assert result["total"]["excluded"] == 0
    assert result["total"]["bins"][1] == 1


def test_repeated_coverage_tracks_added_words_readings_and_exclusions(temporary_settings, tmp_path, monkeypatch):
    from backend.services.series_names import save_series_names

    path = tmp_path / "episode.srt"
    path.write_text("1\n00:00:01,000 --> 00:00:03,000\n猫と犬\n", encoding="utf-8")
    files = [{"path": str(path), "episodeId": 1, "episode": "One"}]
    monkeypatch.setattr(service, "_coverage_sources", lambda *_: ({"title": "Show"}, [1], files))
    words = {}
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: {"words": words})

    def totals():
        result = service.collect_coverage_cues(temporary_settings, 1)
        return result["total"]["known"], result["total"]["total"]

    assert totals() == totals() == (0, 2)
    words["猫"] = {"status": "young", "readingStatuses": {"ねこ": "young"}}
    assert totals() == (1, 2)
    words["猫"]["readingStatuses"]["ねこ"] = "new"
    assert totals() == (0, 2)
    words["犬"] = {"status": "mature"}
    assert totals() == (1, 2)
    save_series_names(temporary_settings, 1, ["犬"])
    assert totals() == (0, 1)
    save_series_names(temporary_settings, 1, [])
    assert totals() == (1, 2)
    words.clear()
    assert totals() == (0, 2)


def test_coverage_reports_actual_text_sources_and_unscored_reasons(temporary_settings, tmp_path, monkeypatch):
    from backend.app import create_app
    from backend.repositories.connection import get_db
    from backend.repositories.library_repository import init_library_db

    init_library_db(temporary_settings.library_db_path)
    monkeypatch.setattr(context, "read_analysis_snapshot", lambda *_: {"words": {}})
    with get_db(temporary_settings.library_db_path) as db:
        db.execute("INSERT INTO series(id, title, normalized_title) VALUES (1, 'Show', 'show')")
        db.executemany(
            """INSERT INTO episodes(id, series_id, normalized_key, episode_number, is_ignored)
               VALUES (?, 1, ?, ?, ?)""",
            [(1, "ep1", 1, 0), (2, "ep2", 2, 0), (3, "ep3", 3, 0), (4, "ep4", 4, 1)],
        )
        for track, episode, filename, content, primary in [
            (11, 1, "primary.idx", "", True),
            (12, 1, "analyzed.srt", "\u732b", False),
            (15, 1, "unused.srt", "English alternative", False),
            (22, 2, "no-eligible-words.srt", "English only", True),
            (33, 3, "only-bitmap.idx", "", True),
            (44, 4, "ignored.srt", "\u732b", True),
        ]:
            path = tmp_path / filename
            path.write_text(f"1\n00:00:01,000 --> 00:00:02,000\n{content}\n", encoding="utf-8")
            db.execute(
                """INSERT INTO library_files(id, series_id, episode_id, file_type, path, relative_path, is_primary)
                   VALUES (?, 1, ?, 'subtitle', ?, ?, ?)""",
                (track, episode, str(path), filename, primary),
            )

    report = service.collect_coverage_cues(temporary_settings, 1)
    assert (report["episodeCount"], report["subtitleEpisodeCount"], report["analyzedEpisodeCount"]) == (3, 2, 1)
    assert report["snapshotUpdatedAt"] is None
    assert report["total"]["total"] == 1
    assert report["sourceTracks"] == [
        {"episodeId": 1, "trackId": 12, "filename": "analyzed.srt", "analysisStatus": "analyzed"},
        {"episodeId": 2, "trackId": 22, "filename": "no-eligible-words.srt", "analysisStatus": "no_tokens"},
        {"episodeId": 3, "trackId": None, "filename": None, "analysisStatus": "no_text"},
    ]
    assert str(tmp_path) not in repr(report)

    client = create_app(temporary_settings, initialize=False).test_client()
    url = "/library/series/1/vocabulary-coverage"
    history = client.post(url).json["job"]["result"]["history"]
    with get_db(temporary_settings.library_db_path) as db:
        db.execute("UPDATE library_files SET is_primary = (id = 12) WHERE episode_id=1")
    assert service.cached_coverage_result(temporary_settings, 1)["revision"] == report["revision"]
    with get_db(temporary_settings.library_db_path) as db:
        db.execute("UPDATE library_files SET id = 19 WHERE id = 12")
    assert service.cached_coverage_result(temporary_settings, 1) is None
    reindexed = service.collect_coverage_cues(temporary_settings, 1)
    assert reindexed["sourceTracks"][0]["trackId"] == 19
    assert reindexed["total"] == report["total"]
    assert client.post(url).json["job"]["result"]["history"] == history
