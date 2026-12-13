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

// Locate each line independently. Short lines can be left-aligned or indented.
function lineBounds(picture: Picture, pixels: Uint8ClampedArray, count: number) {
    const {width, height} = picture;
    const bands: {top: number; bottom: number; left: number; right: number}[] = [];
    for (let y = 0; y < height; y++) {
        let left = width, right = 0;
        for (let x = 0; x < width; x++) {
            if (!pixels[(y * width + x) * 4 + 3]) continue;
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
    if (bands.length === count) return bands;
    return Array.from({length: count}, (_, i) => ({
        top: height * i / count, bottom: height * (i + 1) / count, left: 0, right: width
    }));
}

export function createVobSubTextLayer(canvas: HTMLCanvasElement, signal: AbortSignal) {
    const layer = document.createElement("div");
    layer.id = "vobSubText";
    canvas.after(layer);

    const resize = () => {
        const scale = Math.min(canvas.clientWidth / canvas.width, canvas.clientHeight / canvas.height);
        layer.style.left = (canvas.clientWidth - canvas.width * scale) / 2 + "px";
        layer.style.top = (canvas.clientHeight - canvas.height * scale) / 2 + "px";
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
            resize();
            const lines = subtitle.text.split("\n").map(line => line.trim()).filter(Boolean);
            const bounds = lineBounds(picture, pixels, lines.length);
            lines.forEach((text, i) => {
                const {top, bottom, left, right} = bounds[i];
                const line = document.createElement("div");
                line.className = "subtitle-overlay-line";
                line.dataset.subtitleIndex = String(index);
                line.textContent = text;
                line.style.left = picture.x + left + "px";
                line.style.top = picture.y + top + "px";
                line.style.fontSize = bottom - top + "px";
                layer.append(line);
                line.style.transform = "scaleX(" + (right - left) / Math.max(1, line.offsetWidth) + ")";
            });
        }
    };
}
