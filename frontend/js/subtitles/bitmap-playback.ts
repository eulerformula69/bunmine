import { overlay, video } from "../core/dom.js";
import { state } from "../core/state.js";
import { getAdjustedPlaybackTime } from "../player/playback-loop.js";
import { ankiSubtitleHighlighter, rerenderCurrentSubtitleWithAnkiHighlighter } from "../highlighter/anki-highlighter.js";
import { renderSubtitleFrame, setBitmapRenderer } from "./subtitles.js";
import { pictureLayout } from "./layout.js";
import type { RuntimeSubtitleCue } from "./model.js";
import type { SubtitleFrameEntry } from "./render-model.js";

import type { SubtitleOverlayHighlighter } from "./overlay-types.js";

type BitmapTiming = Pick<RuntimeSubtitleCue, "start" | "end">;

export function matchBitmapText(pictures: BitmapTiming[], subtitles: RuntimeSubtitleCue[]) {
    if (!subtitles.some(cue => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cue.text))) {
        return [];
    }

    // A transcription can correct isolated timestamps while retaining the original cue order.
    const sameStart = (picture: BitmapTiming, cue: RuntimeSubtitleCue) => Math.abs(picture.start - cue.start) <= 0.1;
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

interface BitmapRenderer {
    cues: (BitmapTiming & { x: number; y: number; width: number; height: number })[];
    begin(): void;
    paint(id: number, subtitle: RuntimeSubtitleCue | undefined, index: number, first: boolean, highlighter: SubtitleOverlayHighlighter): void;
    finish(): void;
    clear(): void;
}

export function bindBitmapTrack(
    renderer: BitmapRenderer, canvas: HTMLCanvasElement, toggle: HTMLInputElement,
    hasText: boolean, signal: AbortSignal, fail: (error: unknown) => void, usePictureLayout: boolean
) {
    const { cues } = renderer;
    function matchTrack() {
        const indices = matchBitmapText(cues, state.subtitles);
        if (usePictureLayout) {
            indices.forEach((index, id) => {
                const cue = state.subtitles[index];
                if (cue) Object.assign(cue, pictureLayout(cues[id], canvas, cue.text));
            });
        }
        return indices;
    }
    let matches = matchTrack();
    let previous: number[] = [];

    function drawFrame(time: number, refresh: boolean) {
        const active: number[] = [];
        for (let i = 0; i < cues.length && cues[i].start <= time; i++) {
            const end = Number.isFinite(cues[i].end) ? cues[i].end : cues[i + 1]?.start ?? Infinity;
            if (time < end) active.push(i);
        }
        if (!refresh && previous.length === active.length && active.every((id, i) => previous[i] === id)) return;
        previous = active;
        renderer.begin();
        let first = true;
        const entries: SubtitleFrameEntry[] = active.map(id => {
            const index = matches[id] ?? -1;
            const cue = state.subtitles[index];
            return {
                index, cue, text: cue?.text ?? "",
                paintBitmap() {
                    renderer.paint(id, cue, index, first, ankiSubtitleHighlighter);
                    first = false;
                }
            };
        });
        renderSubtitleFrame(overlay, entries, ankiSubtitleHighlighter);
        renderer.finish();
    }

    const draw = (refresh = false) => {
        if (canvas.hidden || signal.aborted) return;
        try {
            drawFrame(getAdjustedPlaybackTime(video, state.globalSubDelay), refresh);
        } catch (error) {
            fail(error);
        }
    };

    const restoreText = () => {
        setBitmapRenderer();
        renderer.clear();
        rerenderCurrentSubtitleWithAnkiHighlighter();
    };
    signal.addEventListener("abort", restoreText, {once: true});
    const updateMode = () => {
        canvas.hidden = hasText && !toggle.checked;
        if (canvas.hidden) return restoreText();
        setBitmapRenderer(() => draw(true));
        draw(true);
    };
    toggle.addEventListener("change", updateMode, {signal});
    const syncTime = () => draw();
    for (const event of ["seeking", "seeked", "timeupdate"]) {
        video.addEventListener(event, syncTime, {signal});
    }
    document.getElementById("globalSubDelay")?.addEventListener("input", syncTime, {signal});
    updateMode();
    // Short cues can start and end between two timeupdate events.
    if (video.requestVideoFrameCallback && !signal.aborted) {
        const frame = () => {
            draw();
            if (!signal.aborted) id = video.requestVideoFrameCallback(frame);
        };
        let id = video.requestVideoFrameCallback(frame);
        signal.addEventListener("abort", () => video.cancelVideoFrameCallback(id), {once: true});
    }
    return (available: boolean) => {
        hasText = available;
        matches = matchTrack();
        renderer.clear();
        updateMode();
    };
}
