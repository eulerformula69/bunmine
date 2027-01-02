from pathlib import Path

import pytest
from PIL import Image, ImageChops

from backend.services.card_subtitles import CardCaptions
from backend.services.media_export_service import create_animated_webp, create_screenshot
from tests.test_media_export_service import make_settings

FONTS = Path(__file__).resolve().parents[1] / "frontend/fonts"
LINE = "さりげなくすごいこと言わないでください"


@pytest.mark.parametrize("size", [(640, 480), (1920, 1080), (480, 360), (480, 270)])
def test_caption_fits_safe_area_and_long_dialogue_keeps_frame_stable(size):
    frame = Image.new("RGB", size, "gray")
    width, height = size
    texts = ["本当ですか？", LINE, "祐一さんのじゃないんですか？ " + LINE, LINE * 6, ""]
    captions = CardCaptions(size, texts, FONTS)
    blank = captions.render(frame, 4)
    assert blank.height > height
    for index in range(4):
        result = captions.render(frame, index)
        assert result.size == blank.size
        left, top, right, bottom = ImageChops.difference(result, blank).getbbox()
        assert left >= width * 0.04 and right <= width * 0.96
        if index == 3:
            assert top >= height and bottom < blank.height
        else:
            assert top >= height * 0.65 and bottom <= height * 0.96


@pytest.mark.parametrize("export", [create_screenshot, create_animated_webp])
def test_export_retry_and_player_font_independence(export, tmp_path, monkeypatch):
    settings = make_settings(tmp_path)
    (settings.video_dir / "clip.mkv").touch()
    data = {"filename": "clip.mkv", "start": 0, "end": 1, "time": 0, "text": LINE, "fontSize": 20}
    calls = []

    def extract(cmd, _timeout):
        path = Path(cmd[-1].replace("%03d", "001"))
        calls.append(path)
        Image.new("RGB", (480, 270)).save(path)
        if len(calls) == 1:
            raise RuntimeError("interrupted")

    monkeypatch.setattr("backend.services.media_export_service.run_subprocess", extract)
    with pytest.raises(RuntimeError, match="interrupted"):
        export(settings, data)
    assert not calls[0].exists()
    result = export(settings, data)
    assert not result["reused"]
    assert export(settings, {**data, "fontSize": 80}) == {**result, "reused": True}
    assert len(calls) == 2
    with Image.open(settings.screenshot_dir / result["filename"]) as image:
        assert image.getbbox()
