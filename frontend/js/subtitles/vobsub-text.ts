import { appendLineText, textGrid, type TextGrid } from "./vobsub-layout.js";
import type { RuntimeSubtitleCue } from "./model.js";
import type { parseVobSub } from "./vobsub.js";

type Track = ReturnType<typeof parseVobSub>;
export type Picture = Track["cues"][number];

export interface VobSubLine {
    line: HTMLElement;
    grid: TextGrid;
    advances: number[];
    start: number;
    end: number;
    left: number;
    right: number;
    top: number;
    bottom: number;
}

export function matchVobSubText(pictures: Picture[], subtitles: RuntimeSubtitleCue[]) {
    if (!subtitles.some(cue => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cue.text))) {
        return [];
    }

    // A transcription can correct isolated timestamps while retaining the original cue order.
    const sameStart = (picture: Picture, cue: RuntimeSubtitleCue) => Math.abs(picture.start - cue.start) <= 0.1;
    if (pictures.length === subtitles.length &&
        !pictures.some((picture, i) => i > 0 && picture.start === pictures[i - 1].start) &&
        pictures.filter((picture, i) => sameStart(picture, subtitles[i])).length >= pictures.length * 0.95) {
        return pictures.map((_, i) => i);
    }
    const used = new Set<number>();
    return pictures.map(picture => {
        let best = -1;
        let error = Infinity;
        subtitles.forEach((cue, i) => {
            if (!sameStart(picture, cue) || used.has(i) || cue.end <= picture.start || cue.start >= picture.end) return;
            const delta = Math.abs(cue.start - picture.start) +
                (Number.isFinite(picture.end) ? Math.abs(cue.end - picture.end) : 0);
            if (delta < error) {
                best = i;
                error = delta;
            }
        });
        if (best >= 0) used.add(best);
        return best;
    });
}

// Outlines can join the reading above a word to the main text. Measure the bright ink separately.
function inkBands(grid: TextGrid, pixels: Uint8ClampedArray, minimum: number) {
    const {width, height} = grid;
    const bands: {top: number; bottom: number; left: number; right: number}[] = [];
    for (let y = 0; y < height; y++) {
        let left = width, right = 0;
        for (let x = 0; x < width; x++) {
            const offset = grid.offset(x, y);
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

export function inkThreshold(picture: Picture) {
    const brightest = Math.max(...picture.rgba.map(([r, g, b, a]) => a ? r + g + b : 0));
    return Math.max(1, brightest * 0.6);
}

function lineBounds(grid: TextGrid, pixels: Uint8ClampedArray, count: number, threshold: number) {
    const {width, height} = grid;
    const ink = inkBands(grid, pixels, threshold);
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
    const bands = inkBands(grid, pixels, 0);
    if (bands.length === count) return bands;
    return Array.from({length: count}, (_, i) => ({
        top: height * i / count, bottom: height * (i + 1) / count, left: 0, right: width
    }));
}

export function createVobSubTextLayer(canvas: HTMLCanvasElement, signal: AbortSignal) {
    const layer = document.createElement("div");
    layer.id = "vobSubText";
    canvas.after(layer);

    const groups = new Map<Picture, {element: HTMLElement; rows: VobSubLine[]}>();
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
        clear() {
            groups.clear();
            layer.replaceChildren();
        },
        retain(visible: Set<Picture>) {
            for (const [picture, group] of groups) {
                if (visible.has(picture)) continue;
                group.element.remove();
                groups.delete(picture);
            }
        },
        show(picture: Picture, pixels: Uint8ClampedArray, subtitle: RuntimeSubtitleCue, index: number): VobSubLine[] {
            const existing = groups.get(picture);
            if (existing) return existing.rows;
            resize();
            const element = document.createElement("div");
            element.className = "vobsub-picture";
            element.style.position = "absolute";
            element.style.top = picture.y + "px";
            layer.append(element);
            const lines = Array.from(subtitle.text.matchAll(/[^\n]+/g)).filter(match => match[0].trim());
            const vertical = picture.height > picture.width * 1.25 &&
                lines.some(match => match[0].trim().length > lines.length);
            const grid = textGrid(picture.width, picture.height, vertical);
            const threshold = inkThreshold(picture);
            const bounds = lineBounds(grid, pixels, lines.length, threshold);
            const rows = lines.map((match, i) => {
                const text = match[0].trim();
                const start = match.index! + match[0].indexOf(text);
                const {top, bottom, left, right} = bounds[i];
                const line = document.createElement("div");
                line.className = "subtitle-overlay-line";
                line.dataset.subtitleIndex = String(index);
                const advances = appendLineText(line, text, bounds[i], grid, pixels, threshold);
                if (vertical) line.style.writingMode = "vertical-rl";
                line.style.left = picture.x + (vertical ? picture.width - bottom : left) + "px";
                line.style.top = (vertical ? left : top) + "px";
                line.style.fontSize = (bottom - top) * 0.9 + "px";
                line.style.lineHeight = bottom - top + "px";
                element.append(line);
                const length = vertical ? line.offsetHeight : line.offsetWidth;
                const scale = (right - left) / Math.max(1, length);
                line.style.transform = vertical ? "scaleY(" + scale + ")" : "scaleX(" + scale + ")";
                return {line, grid, advances, start, end: start + text.length, ...bounds[i]};
            });
            groups.set(picture, {element, rows});
            return rows;
        }
    };
}
