import type { RuntimeSubtitleCue } from "./model.js";
import type { parseVobSub } from "./vobsub.js";

type Track = ReturnType<typeof parseVobSub>;
type Picture = Track["cues"][number];

export function matchVobSubText(pictures: Picture[], subtitles: RuntimeSubtitleCue[]) {
    if (!subtitles.some(cue => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cue.text))) {
        return [];
    }

    // A transcription can correct isolated timestamps while retaining the original cue order.
    const sameStart = (picture: Picture, cue: RuntimeSubtitleCue) => Math.abs(picture.start - cue.start) <= 0.1;
    if (pictures.length === subtitles.length &&
        pictures.filter((picture, i) => sameStart(picture, subtitles[i])).length >= pictures.length * 0.95) {
        return pictures.map((_, i) => i);
    }
    return pictures.map(picture => subtitles.findIndex(cue =>
        sameStart(picture, cue) && cue.end > picture.start && cue.start < picture.end
    ));
}

// Outlines can join the reading above a word to the main text. Measure the bright ink separately.
function inkBands(picture: Picture, pixels: Uint8ClampedArray, minimum: number) {
    const {width, height} = picture;
    const bands: {top: number; bottom: number; left: number; right: number}[] = [];
    for (let y = 0; y < height; y++) {
        let left = width, right = 0;
        for (let x = 0; x < width; x++) {
            const offset = (y * width + x) * 4;
            if (!pixels[offset + 3] || pixels[offset] + pixels[offset + 1] + pixels[offset + 2] < minimum) continue;
            left = Math.min(left, x);
            right = x + 1;
        }
        if (!right) continue;
        const last = bands[bands.length - 1];
        if (!last || last.bottom !== y) {
            bands.push({top: y, bottom: y + 1, left, right});
        } else {
            last.bottom++;
            last.left = Math.min(last.left, left);
            last.right = Math.max(last.right, right);
        }
    }
    return bands;
}

function lineBounds(picture: Picture, pixels: Uint8ClampedArray, count: number) {
    const {width, height} = picture;
    const brightest = Math.max(...picture.rgba.map(([r, g, b, a]) => a ? r + g + b : 0));
    const ink = inkBands(picture, pixels, brightest * 0.6);
    const tallest = Math.max(...ink.map(band => band.bottom - band.top));
    const main = ink.filter(band => band.bottom - band.top >= tallest * 0.65);
    if (main.length === count) {
        const pad = Math.round(tallest * 0.06);
        return main.map(({top, bottom, left, right}) => ({
            top: Math.max(0, top - pad),
            bottom: Math.min(height, bottom + pad),
            left: Math.max(0, left - pad),
            right: Math.min(width, right + pad)
        }));
    }
    const bands = inkBands(picture, pixels, 0);
    if (bands.length === count) return bands;
    return Array.from({length: count}, (_, i) => ({
        top: height * i / count, bottom: height * (i + 1) / count, left: 0, right: width
    }));
}

function appendLineText(line: HTMLElement, text: string) {
    // Speaker brackets occupy much less space than a kanji in broadcast subtitles.
    for (const part of text.split(/([（）])/u)) {
        if (!part) continue;
        if (part === "（" || part === "）") {
            const bracket = document.createElement("span");
            bracket.className = "vobsub-bracket";
            bracket.textContent = part;
            line.append(bracket);
        } else {
            line.append(part);
        }
    }
}

export function createVobSubTextLayer(canvas: HTMLCanvasElement, signal: AbortSignal) {
    const layer = document.createElement("div");
    layer.id = "vobSubText";
    canvas.after(layer);

    let pictureTop = 0;
    const resize = () => {
        const scale = Math.min(canvas.clientWidth / canvas.width, canvas.clientHeight / canvas.height);
        layer.style.left = (canvas.clientWidth - canvas.width * scale) / 2 + "px";
        layer.style.top = (canvas.clientHeight - canvas.height * scale) / 2 + pictureTop * scale + "px";
        layer.style.transform = "scale(" + scale + ")";
    };
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    signal.addEventListener("abort", () => {
        observer.disconnect();
        layer.remove();
    }, {once: true});

    return {
        clear: () => layer.replaceChildren(),
        show(picture: Picture, pixels: Uint8ClampedArray, subtitle: RuntimeSubtitleCue, index: number) {
            pictureTop = picture.y;
            resize();
            const lines = subtitle.text.split("\n").map(line => line.trim()).filter(Boolean);
            const bounds = lineBounds(picture, pixels, lines.length);
            lines.forEach((text, i) => {
                const {top, bottom, left, right} = bounds[i];
                const line = document.createElement("div");
                line.className = "subtitle-overlay-line";
                line.dataset.subtitleIndex = String(index);
                appendLineText(line, text);
                line.style.left = picture.x + left + "px";
                line.style.top = top + "px";
                line.style.fontSize = (bottom - top) * 0.9 + "px";
                line.style.lineHeight = bottom - top + "px";
                layer.append(line);
                line.style.transform = "scaleX(" + (right - left) / Math.max(1, line.offsetWidth) + ")";
            });
        }
    };
}
