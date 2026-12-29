from copy import deepcopy

from backend.services import vocabulary_context as context
import pytest

from backend.services import mining_simulation as service
from backend.services.japanese_analysis_service import analysis_units
from backend.services.subtitle_analysis import VocabularyReportError
from backend.services.vocabulary_coverage import calculate_coverage


def cue(sentence, episode=1):
    return {"episodeId": episode, "episode": str(episode), "sentence": sentence,
            "tokens": analysis_units(sentence)}


def test_mining_simulation_does_not_make_other_readings_known():
    popular = cue("人気")
    crowd = cue("人気", episode=2)
    popular["tokens"][0]["reading"] = "ニンキ"
    crowd["tokens"][0]["reading"] = "ヒトケ"
    cues = [popular, crowd]
    statuses, readings = {}, {}
    assert service.apply_mined_words(cues, statuses, readings, [{"word": "人気", "reading": "ニンキ"}]) == 1
    totals = calculate_coverage(cues, statuses, readings)["total"]
    assert totals["known"] == 1
    assert totals["bins"][0] == 1
    assert totals["bins"][1] == 1


def test_simulate_mining_uses_ranked_distinct_targets_without_modifying_snapshot(monkeypatch, temporary_settings, tmp_path):
    path = tmp_path / "test.srt"
    path.touch()
    cues = [cue("猫と犬")]
    vocabulary = ({}, {})
    original = deepcopy(vocabulary)
    recs = [
        {"targetId": "猫[ねこ]", "word": "猫", "reading": "ネコ", "unknownCount": 1, "score": 92, "Q": 85},
        {"targetId": "猫[ねこ]", "word": "猫", "reading": "ネコ", "unknownCount": 1, "score": 90, "Q": 80},
        {"targetId": "犬[いぬ]", "word": "犬", "reading": "イヌ", "unknownCount": 2, "score": 81, "Q": 72},
    ]
    monkeypatch.setattr(service, "collect_recommendations",
                        lambda *_args, **_kwargs: {
                            "groups": [{"best": recs[0]}, {"best": recs[2]}],
                            "uniqueTargets": 2, "revision": "r",
                        })
    monkeypatch.setattr(service, "_recommendation_sources",
                        lambda *_args: ({}, [1], [{"episodeId": 1, "episode": "1", "path": str(path)}]))
    monkeypatch.setattr(context, "cached_cues", lambda *_args: iter(cues))
    monkeypatch.setattr(context, "coverage_words", lambda *_args, **kw: vocabulary)
    monkeypatch.setattr(context, "read_series_names", lambda *_args: [])
    monkeypatch.setattr(service, "recommendations_revision", lambda *_args: {"revision": "r"})
    result = service.simulate_mining(temporary_settings, 1, {"count": 1, "maxUnknown": 2, "minScore": 80, "minQ": 70})
    assert result["selectedWords"] == ["猫"]
    assert (result["selectedCount"], result["availableCount"], result["appliedCount"]) == (1, 2, 1)
    assert result["before"]["known"] == 0
    assert result["after"]["known"] == 1
    assert result["after"]["bins"][1] == 1
    assert vocabulary == original


@pytest.mark.parametrize("options", [{"count": 0}, {"count": True}, {"count": 10001},
                                     {"maxUnknown": 4}, {"minScore": -1}, {"minQ": 101}, {"episodeIds": []}, {"minFrequency": 0}])
def test_mining_simulation_rejects_invalid_options(options):
    with pytest.raises(VocabularyReportError):
        service.simulate_mining(None, 1, options)


def test_incremental_forecast_matches_full_pass_across_readings_and_compounds(temporary_settings):
    cues = [cue("人気"), cue("人気", 2), cue("図書館に行く"), cue("猫を見る"), cue("今日は晴れだ。")]
    cues[0]["tokens"][0]["reading"] = "ニンキ"
    cues[1]["tokens"][0]["reading"] = "ヒトケ"
    original = ({"見る": "young"}, {"人気": {"にんき": "new", "ひとけ": "new"}})
    analysis = context.VocabularyContext(temporary_settings, [1, 2], [], {}, original, [])
    before = analysis.coverage(cues)["total"]
    for statuses, readings in [
        ({"見る": "young"}, {"人気": {"にんき": "young", "ひとけ": "new"}}),
        ({"図書館": "mature", "猫": "young"}, {}),
        ({"図書館に行く": "young"}, {}),
        original,
    ]:
        expected = calculate_coverage(cues, statuses, readings)["total"]
        assert analysis.simulate(cues, statuses, readings) == {"ok": True, "before": before, "after": expected}
