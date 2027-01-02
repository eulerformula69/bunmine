"""Lay out card captions in the same coordinate system for stills and animations."""

import re
from functools import lru_cache
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

LAYOUT_VERSION = 2
WIDTH = 960
SAFE_WIDTH = 864
NO_START = "。、，．！？：；）」』】〉》〕…ーっゃゅょぁぃぅぇぉッャュョァィゥェォ.,!?)]"
NO_END = "（「『【〈《〔(["


def break_cost(text, pos):
    if pos == len(text) or text[pos].isspace() or text[pos - 1].isspace():
        return 0
    left, right = text[pos - 1], text[pos]
    if left in NO_END or right in NO_START:
        return 1000000
    if left in "。？！、」』" or left in "はがをにでともへ":
        return 200
    if left.isascii() and right.isascii() and left.isalnum() and right.isalnum():
        return 50000
    return 8000


def wrap(text, font, stroke):
    """Minimize uneven line lengths while preferring natural Japanese breaks."""
    @lru_cache(maxsize=512)
    def advance(char):
        return font.getlength(char)

    costs = [float("inf")] * len(text) + [0]
    ends = [0] * len(text)
    for start in reversed(range(len(text))):
        width = 2 * stroke
        for end in range(start + 1, len(text) + 1):
            width += advance(text[end - 1])
            if width > SAFE_WIDTH and end > start + 1:
                break
            cost = costs[end] + (SAFE_WIDTH - width) ** 2 + break_cost(text, end)
            if cost < costs[start]:
                costs[start], ends[start] = cost, end

    lines = []
    start = 0
    while start < len(text):
        end = ends[start]
        while end > start + 1:
            left, _, right, _ = font.getbbox(text[start:end].strip(), stroke_width=stroke)
            if right - left <= SAFE_WIDTH:
                break
            end -= 1
        line = text[start:end].strip()
        if line:
            lines.append(line)
        start = end
    return lines


def caption(text, height, fonts_dir):
    path = Path(fonts_dir) / "NotoSansJP-Bold.ttf"
    if not path.exists():
        path = Path(__file__).resolve().parents[2] / "frontend/fonts/NotoSansJP-Bold.ttf"
    sentences = re.split(r"(?<=[。！？!?]) *", text)
    sentences = [sentence for sentence in sentences if sentence]
    choices = []
    for size in (48, 44, 40, 36):
        font = ImageFont.truetype(str(path), size)
        stroke = round(size * 0.08)
        step = round(size * 1.2)
        lines = wrap(text, font, stroke)
        if len(lines) > 3 or step * len(lines) > height * 0.30:
            continue
        if len(lines) == 1:
            return paint(lines, font, stroke, step), False
        if len(sentences) == 2 and all(len(wrap(part, font, stroke)) == 1 for part in sentences):
            return paint(sentences, font, stroke, step), False
        choices.append((lines, font, stroke, step))
        if len(lines) == 2 and len(sentences) != 2:
            break
    if choices:
        return paint(*min(choices, key=lambda option: len(option[0]))), False
    if len(sentences) > 1:
        lines = [line for part in sentences for line in wrap(part, font, stroke)]
    return paint(lines, font, stroke, step), True


def paint(lines, font, stroke, step):
    layer = Image.new("RGBA", (WIDTH, len(lines) * step))
    draw = ImageDraw.Draw(layer)
    for index, line in enumerate(lines):
        x0, y0, x1, y1 = font.getbbox(line, stroke_width=stroke)
        x = (WIDTH - x1 - x0) // 2
        y = index * step + (step - y1 - y0) // 2
        draw.text((x, y), line, font=font, fill="white", stroke_width=stroke, stroke_fill="black")
    return layer


class CardCaptions:
    def __init__(self, frame_size, texts, fonts_dir):
        width, height = frame_size
        scale = width / WIDTH
        self.margin = round(height * 0.05)
        self.extra = 0
        self.layers = {}
        self.keys = [" ".join(text.split()) for text in texts]
        for key in set(self.keys) - {""}:
            layer, below = caption(key, round(height / scale), fonts_dir)
            layer = layer.resize((width, max(1, round(layer.height * scale))), Image.Resampling.LANCZOS)
            self.layers[key] = layer, below
            if below:
                self.extra = max(self.extra, layer.height + self.margin)

    def render(self, frame, index=0):
        image = Image.new("RGB", (frame.width, frame.height + self.extra), "#151515")
        image.paste(frame)
        key = self.keys[index]
        if key:
            layer, below = self.layers[key]
            y = frame.height - self.margin - layer.height
            if below:
                y = frame.height + (self.extra - layer.height) // 2
            image.paste(layer, (0, y), layer)
        return image
