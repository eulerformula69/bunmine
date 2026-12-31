import time
from backend.services.job_service import get_job
import json
import math
import sqlite3

from backend.services import vocabulary_context as context
import pytest

from backend.app import create_app
from backend.routes import mining_recommendation_routes as rec_routes
from backend.repositories.connection import get_db
from backend.repositories.candidate_repository import migrate_candidates, migrate_candidate_revisions
from backend.services.japanese_analysis_service import analysis_units
from backend.services.mining_recommendations import (
    GENERAL_FREQ_UNKNOWN,
    collect_recommendations,
    combined_score,
    difficulty_score,
    evaluate_sentence_quality,
    general_frequency_score,
    rank_cues,
    recommendations_revision,
    series_frequency_score,
)
from backend.services.vocabulary_coverage import analyze_cue
from backend.services import mining_recommendations as mr


def _cue(text, episode_id=1, start=10.0, end=12.0, episode="Ep 1"):
    return {
        "episodeId": episode_id,
        "episode": episode,
        "trackId": 1,
        "start": start,
        "end": end,
        "sentence": text,
        "tokens": analysis_units(text),
    }


def test_recommendation_neighbors_follow_episode_timeline_and_stable_ties():
    def row(episode, start, text):
        return {"episodeId": episode, "start": start, "end": start + 1, "sentence": text}

    original = [row(3, 70, "main"), row(3, 5, "sign"), row(3, 5, "intro"),
                row(3, 5, "intro"), row(1, 13, "other")]
    assert mr._dedupe_cues(original) == [original[i] for i in [1, 2, 0, 4]]


def test_analyze_cue_shared_with_coverage():
    res = analyze_cue("猫を見る", analysis_units("猫を見る"), {"見る": "mature"}, {})
    assert res["excludedReason"] is None
    assert res["total"] == 2
    assert res["known"] == 1
    assert res["unknown"] == 1
    unknown_words = [o["lemma"] for o in res["occurrences"] if not o["learned"]]
    assert unknown_words == ["猫"]


def test_difficulty_and_frequency_formulas():
    assert difficulty_score(1, 1) == 100.0
    assert difficulty_score(2, 2) == 65.0
    assert difficulty_score(2, 1) == 80.0
    assert difficulty_score(3, 3) == 30.0
    assert difficulty_score(3, 1) == 45.0
    assert difficulty_score(4, 4) == 15.0
    assert difficulty_score(5, 5) == 0.0
    assert difficulty_score(6, 1) == 15.0

    assert math.isclose(series_frequency_score(1), 100 * math.log(2) / math.log(21), abs_tol=0.01)
    assert math.isclose(series_frequency_score(20), 100.0, abs_tol=0.01)
    assert math.isclose(series_frequency_score(50), 100.0, abs_tol=0.01)

    assert general_frequency_score(100) == 100.0
    assert general_frequency_score(50000) == 0.0
    assert 40 < general_frequency_score(5000) < 60

    # Without general frequency, divide weighted sum by 0.85
    assert math.isclose(combined_score(100, 90, 80, None), 92.3529, abs_tol=0.01)
    assert math.isclose(combined_score(100, 90, 80, 60), 87.5)
    assert math.isclose(combined_score(100, 100, 100, 100), 100.0, abs_tol=0.01)


def test_quality_prefers_complete_sentence_over_fragment():
    complete = _cue("もう覚悟はできている。")
    conversational = _cue("覚悟しろ！")
    fragment = _cue("覚悟…")
    dependent = _cue("だから、その覚悟がさ…")

    q_complete = evaluate_sentence_quality(complete["sentence"], complete["tokens"])
    q_conv = evaluate_sentence_quality(conversational["sentence"], conversational["tokens"])
    q_frag = evaluate_sentence_quality(fragment["sentence"], fragment["tokens"])
    q_dep = evaluate_sentence_quality(dependent["sentence"], dependent["tokens"])

    assert q_complete["Q"] > q_frag["Q"]
    assert q_complete["Q"] > q_dep["Q"]
    assert q_conv["Q"] > q_frag["Q"]
    assert q_dep["I"] < 100


def test_context_merging_improves_split_subtitle():
    cues = [
        _cue("もし明日までに", start=1.0, end=2.0),
        _cue("覚悟が決まらなかったら", start=2.2, end=3.5),
        _cue("先に行くよ。", start=3.7, end=5.0),
    ]
    statuses = {"明日": "mature", "決まる": "mature", "先": "mature", "行く": "mature"}
    result = rank_cues(cues, statuses, {})
    target_recs = [r for r in result["recommendations"] if r["word"] == "覚悟"]
    assert target_recs
    best = target_recs[0]
    assert "覚悟" in best["sentence"]
    # Merged range covers all 3 lines with same single unknown word
    assert best["rangeEnd"] - best["rangeStart"] >= 1


def test_repeated_unknown_scores_higher_than_two_distinct():
    statuses = {"見る": "mature"}
    one_word = [_cue("猫と猫を見る", start=1.0, end=2.0)]
    two_words = [_cue("猫と犬を見る", start=1.0, end=2.0)]

    r_one = rank_cues(one_word, statuses, {})["recommendations"][0]
    r_two = rank_cues(two_words, statuses, {})["recommendations"][0]
    assert r_one["uniqueUnknownCount"] == 1
    assert r_two["uniqueUnknownCount"] == 2
    assert r_one["D"] > r_two["D"]


def test_general_frequency_unknown_word_gets_neutral_score():
    cues = [_cue("覚悟を決める。")]
    statuses = {"決める": "mature"}
    freq_index = {"決める": 500}
    res = rank_cues(cues, statuses, {}, freq_index=freq_index, freq_meta={"name": "test", "version": "1"})
    rec = [r for r in res["recommendations"] if r["word"] == "覚悟"][0]
    assert rec["F_general"] == GENERAL_FREQ_UNKNOWN
    assert rec["generalFrequencyKnown"] is False


def test_pending_and_rejected_candidate_filtering():
    cues = [
        _cue("覚悟を決める。", start=1.0, end=2.0),
        _cue("もう覚悟はできている。", start=10.0, end=12.0),
    ]
    statuses = {"決める": "mature", "できる": "mature"}

    # Pending hides the word completely
    pending = rank_cues(cues, statuses, {}, pending_keys={(1, "覚悟")})
    assert all(r["word"] != "覚悟" for r in pending["recommendations"])

    # Rejected hides only that specific sentence, keeping the other example
    rejected = rank_cues(cues, statuses, {}, rejected_pairs={(1, "覚悟", "覚悟を決める。")})
    kept = [r for r in rejected["recommendations"] if r["word"] == "覚悟"]
    assert len(kept) == 1
    assert kept[0]["sentence"] == "もう覚悟はできている。"


def test_collect_and_quality_cache_independent_of_anki(temporary_settings, tmp_path, monkeypatch):
    srt = tmp_path / "ep1.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:03,000\nもう覚悟はできている。\n", encoding="utf-8")
    files = [{"episodeId": 1, "episode": "Ep 1", "trackId": 10, "path": str(srt)}]
    monkeypatch.setattr(mr, "_recommendation_sources", lambda *_, **__: ({"id": 1, "title": "Show"}, [1], files))

    words = {"できる": {"status": "mature"}}
    monkeypatch.setattr(context, "coverage_words", lambda *_, **kw: ({k: "mature" for k in words}, {}))
    temporary_settings.data_dir.mkdir(parents=True, exist_ok=True)
    with get_db(temporary_settings.library_db_path) as conn:
        migrate_candidates(conn)
        migrate_candidate_revisions(conn)
        conn.execute("CREATE TABLE episodes (id INTEGER, series_id INTEGER)")
        conn.execute("INSERT INTO episodes VALUES (1, 1)")

    first = collect_recommendations(temporary_settings, 1)
    assert first["ok"] is True
    assert first["totalRecommendations"] >= 1
    assert first["cached"] is False

    def unexpected_analysis(*args, **kwargs):
        raise AssertionError("An unchanged report must reuse its complete result")

    with monkeypatch.context() as cache_check:
        cache_check.setattr(context, "cached_cues", unexpected_analysis)
        cache_check.setattr(mr, "rank_cues", unexpected_analysis)
        repeated = collect_recommendations(temporary_settings, 1)
        assert repeated["cached"] is True
        assert repeated["recommendations"] == first["recommendations"]
        player = mr.collect_episode_recommendations(temporary_settings, 1, min_score=0, min_q=0)
        assert player["cached"] is True
        assert player["revision"] == first["revision"]
        assert player["recommendations"] == [rec for rec in first["recommendations"]
                                              if rec["unknownCount"] == 1 or
                                              (rec["unknownCount"] == 2 and rec["uniqueUnknownCount"] == 1)]

    cache_files = list((temporary_settings.data_dir / "recommendation-quality-cache").glob("*.json"))
    assert cache_files
    mtime_before = cache_files[0].stat().st_mtime_ns

    # Changing Anki knowledge changes revision and recommendations without rewriting quality cache
    monkeypatch.setattr(context, "coverage_words", lambda *_, **kw: ({"できる": "mature", "覚悟": "mature"}, {}))
    rev1 = first["revision"]
    rev2 = recommendations_revision(temporary_settings, 1)["revision"]
    assert rev1 != rev2

    second = collect_recommendations(temporary_settings, 1)
    assert second["cached"] is False
    assert all(r["word"] != "覚悟" for r in second["recommendations"])
    assert cache_files[0].stat().st_mtime_ns == mtime_before


def test_api_routes_for_recommendations(temporary_settings, tmp_path, monkeypatch):
    temporary_settings.data_dir.mkdir(parents=True, exist_ok=True)
    with get_db(temporary_settings.library_db_path) as conn:
        migrate_candidates(conn)
        migrate_candidate_revisions(conn)
    client = create_app(temporary_settings, initialize=False).test_client()
    srt = tmp_path / "ep1.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:03,000\nもう覚悟はできている。\n", encoding="utf-8")
    files = [{"episodeId": 1, "episode": "Ep 1", "trackId": 10, "path": str(srt)}]
    monkeypatch.setattr(mr, "_recommendation_sources", lambda *_, **__: ({"id": 1, "title": "Show"}, [1], files))
    monkeypatch.setattr(context, "coverage_words", lambda *_, **kw: ({"できる": "mature"}, {}))

    rev = client.get("/library/series/1/mining-recommendations/revision")
    assert rev.status_code == 200
    assert json.loads(rev.data)["ok"] is True

    started = client.post("/library/series/1/mining-recommendations", json={"mode": "tools", "maxExamples": 3})
    assert started.status_code == 202
    job_id = json.loads(started.data)["job"]["id"]
    deadline = time.monotonic() + 30
    job = get_job(job_id)
    while job["status"] in {"queued", "running"} and time.monotonic() < deadline:
        time.sleep(0.01)
        job = get_job(job_id)
    assert job["status"] == "completed", job
    assert job["result"]["ok"] is True
    assert "recommendations" not in job["result"]
    assert isinstance(job["result"]["groups"], list)

    # A repeat request returns a completed snapshot without scheduling a worker.
    original_start = rec_routes.start_job
    monkeypatch.setattr(rec_routes, "start_job", lambda *a, **k: (_ for _ in ()).throw(
        AssertionError("Existing result must not start a worker")))
    cached = client.post("/library/series/1/mining-recommendations", json={"mode": "tools", "maxExamples": 3})
    assert cached.status_code == 202
    cached_job = cached.json["job"]
    assert cached_job["status"] == "completed"
    assert cached_job["result"]["cached"] is True
    assert client.get(f"/library/jobs/{cached_job['id']}").json["job"]["result"] == cached_job["result"]
    monkeypatch.setattr(rec_routes, "start_job", original_start)

    # Invalid filter returns 400
    bad = client.post("/library/series/1/mining-recommendations", json={"mode": "invalid"})
    assert bad.status_code == 400

    # Episode endpoint wired properly
    monkeypatch.setattr(rec_routes, "collect_episode_recommendations", lambda *_, **__: {"ok": True, "recommendations": []})
    ep = client.get("/library/episodes/1/mining-recommendations")
    assert ep.status_code == 200
    assert json.loads(ep.data)["ok"] is True


@pytest.mark.parametrize("repository_function", ["recommendation_candidate_rows", "recommendation_candidate_revisions"])
def test_candidate_read_failure_does_not_cache_recommendations(
    repository_function, temporary_settings, tmp_path, monkeypatch
):
    srt = tmp_path / "ep1.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:03,000\n猫を見る。\n", encoding="utf-8")
    files = [{"episodeId": 1, "episode": "Ep 1", "trackId": 10, "path": str(srt)}]
    monkeypatch.setattr(mr, "_recommendation_sources", lambda *_, **__: ({"id": 1, "title": "Show"}, [1], files))
    monkeypatch.setattr(context, "coverage_words", lambda *_, **kw: ({}, {}))
    temporary_settings.data_dir.mkdir(parents=True, exist_ok=True)
    with get_db(temporary_settings.library_db_path) as conn:
        migrate_candidates(conn)
        migrate_candidate_revisions(conn)

    def unavailable(*args):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(mr, repository_function, unavailable)
    with pytest.raises(mr.VocabularyReportError, match="Mining candidates unavailable"):
        collect_recommendations(temporary_settings, 1)
    assert not list((temporary_settings.data_dir / "recommendation-result-cache").glob("*.json"))


def test_bccwj_import_matches_reading_and_rejects_bad_replacement(temporary_settings, tmp_path):
    from zipfile import ZipFile
    from backend.import_bccwj import TABLE, import_table
    from backend.services.mining_recommendation_scoring import _load_general_frequency, _lookup_general_rank

    archive = tmp_path / "source.zip"
    directory = temporary_settings.data_dir / "frequency"
    header = "rank\tlForm\tlemma\tpos\n"
    with ZipFile(archive, "w") as out:
        out.writestr(TABLE, header + "1200\tニンキ\t人気\tn\n20000\tヒトケ\t人気\tn\n")
    for _ in range(2):
        assert import_table(archive, directory) == 2
    ranks, meta = _load_general_frequency(temporary_settings)
    assert meta["version"] == "1.0"
    assert _lookup_general_rank(ranks, "人気", "にんき") == 1200
    assert _lookup_general_rank(ranks, "人気", "ヒトケ") == 20000
    assert _lookup_general_rank(ranks, "人気", "other") is None
    with ZipFile(archive, "w") as out:
        out.writestr(TABLE, "bad")
    with pytest.raises(ValueError):
        import_table(archive, directory)
    assert _load_general_frequency(temporary_settings) == (ranks, meta)


def test_sound_caption_cannot_be_a_target_even_when_merged_with_dialogue():
    results = rank_cues([_cue("（ドアを開ける音）"), _cue("誰か来た？", start=12.1, end=14)], {}, {})
    assert results["recommendations"]
    assert not {r["word"] for r in results["recommendations"]} & {"開ける", "ドア", "音"}


def test_tools_save_revalidates_current_track_and_reuses_saved_scene(temporary_settings, tmp_path, monkeypatch):
    from backend.services import recommendation_capture as capture
    from backend.repositories.library_repository import init_library_db

    temporary_settings.data_dir.mkdir()
    init_library_db(temporary_settings.library_db_path)
    srt = tmp_path / "captions.srt"
    srt.write_text("1\n00:00:01,000 --> 00:00:02,000\n猫が\n\n2\n00:00:02,100 --> 00:00:03,000\n来た。\n",
                   encoding="utf-8")
    files = [{"episodeId": 1, "episode": "1", "trackId": 7, "path": str(srt)}]
    monkeypatch.setattr(capture, "_recommendation_sources", lambda *_: ({}, [1], files))
    monkeypatch.setattr(capture, "get_episode_playback", lambda *_: {"playback": {"seriesId": 2, "videoFileId": 3}})
    monkeypatch.setattr("backend.services.candidate_service.source_details", lambda *_: ("stable", 1))
    rec = dict(id="r1", word="猫", episodeId=1, trackId=7, start=1, end=3, anchorStart=1, anchorEnd=2,
               sentence="猫が 来た。")
    client = create_app(temporary_settings, initialize=False).test_client()
    url = "/library/series/2/mining-recommendations/save"
    assert client.post(url, json={**rec, "trackId": 8}).status_code == 409
    first = client.post(url, json=rec)
    assert first.status_code == 200
    assert client.post(url, json=rec).json == first.json
    saved, = client.get("/mining-candidates").json["candidates"]
    assert saved["snapshot"]["combinedText"] == rec["sentence"]
    assert saved["snapshot"]["context"]["end"] == 1
    srt.write_text(srt.read_text(encoding="utf-8").replace("猫", "犬"), encoding="utf-8")
    assert client.post(url, json=rec).status_code == 409
