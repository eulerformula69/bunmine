import json

import pytest

from backend.services import mining_recommendations as recommendations
from backend.services import mining_simulation as forecast
from backend.services import vocabulary_context as context


def _rec(target_id, word, reading, score=75, unknown=1, frequency=3, example=0):
    return {"id": f"{target_id}:{example}", "targetId": target_id, "word": word, "reading": reading,
            "score": score, "Q": 85, "unknownCount": unknown, "seriesCount": frequency, "episodeCount": 1}


def test_project_filters_full_ranking_before_example_cap_and_retains_readings():
    raw = [_rec("one:a", "same", "a", score=96-i, unknown=2, example=i) for i in range(4)] + [
        _rec("two:c", "other", "c", score=90),
        _rec("one:a", "same", "a", unknown=1, example=4),
        _rec("one:b", "same", "b", unknown=1),
        _rec("rare", "rare", "d", frequency=1),
        _rec("low-score", "low", "e", score=74.9),
    ]
    projected = recommendations._project_result({"recommendations": raw}, "tools", 3, 75.0, 85.0, 1, 2)
    assert [group["best"]["id"] for group in projected["groups"]] == ["two:c:0", "one:a:4", "one:b:0"]
    assert projected["uniqueTargets"] == 3
    assert len(raw) == 9


def test_forecast_selection_matches_uncapped_groups_and_reuses_base_cache(temporary_settings, monkeypatch):
    known = ({}, {})
    def sources(*_, **__):
        return {"title": "Show"}, [1], []

    monkeypatch.setattr(recommendations, "_recommendation_sources", sources)
    monkeypatch.setattr(forecast, "_recommendation_sources", sources)
    monkeypatch.setattr(recommendations, "_candidates_signature", lambda *_: "candidates")
    monkeypatch.setattr(recommendations, "_candidate_filters", lambda *_: (set(), set()))
    monkeypatch.setattr(recommendations, "_load_general_frequency", lambda *_: (None, {}))
    monkeypatch.setattr(context, "coverage_words", lambda *_, **__: known)

    rows = [_rec(f"word:{i}", "same" if i < 2 else str(i), str(i), score=75, unknown=1) for i in range(202)]
    rows.insert(0, _rec("excluded", "a", "a", score=95, unknown=2))
    builds = []

    def rank(*_, **options):
        builds.append(options["max_unknown"])
        return {"recommendations": rows, "analyzedEpisodeCount": 0}

    monkeypatch.setattr(recommendations, "rank_cues", rank)
    direct = recommendations.collect_recommendations(temporary_settings, 1)
    report = recommendations.cached_recommendations_result(temporary_settings, 1, max_unknown=1)
    assert report["cached"] is True
    assert [g["targetId"] for g in report["groups"]] == [r["targetId"] for r in rows[1:]]
    assert direct["groups"][0]["targetId"] == "excluded"
    cache_files = list((temporary_settings.data_dir / "recommendation-result-cache").glob("*.json"))
    assert len(cache_files) == 1
    assert "groups" not in json.loads(cache_files[0].read_text(encoding="utf-8"))

    mined = forecast.simulate_mining(temporary_settings, 1, {
        "episodeIds": [1], "count": 201, "maxUnknown": 1, "expectedRevision": report["revision"],
    })
    assert (mined["selectedCount"], mined["availableCount"]) == (201, 202)
    assert [r["targetId"] for r in mined["selectedTargets"]] == [g["targetId"] for g in report["groups"][:201]]
    assert [r["reading"] for r in mined["selectedTargets"][:2]] == ["0", "1"]
    assert mined["before"] == mined["after"]  # Fixture has no eligible cues.
    assert known == ({}, {})
    assert builds == [5]

    with pytest.raises(recommendations.StaleRecommendationsError):
        forecast.simulate_mining(temporary_settings, 1, {
            "episodeIds": [1], "expectedRevision": "obsolete",
        })
    assert builds == [5]


def test_player_and_tools_require_their_own_cache_shape(tmp_path):
    path = tmp_path / "recommendations.json"
    valid_base = {"ok": True, "seriesId": 1, "revision": "r", "recommendations": []}
    path.write_text(json.dumps(valid_base), encoding="utf-8")
    assert recommendations._read_result_cache(path, "r", 1, "player") is None
    assert recommendations._read_result_cache(path, "r", 1, "tools") == valid_base
    path.write_text(json.dumps({**valid_base, "recommendations": [None]}), encoding="utf-8")
    assert recommendations._read_result_cache(path, "r", 1, "tools") is None
