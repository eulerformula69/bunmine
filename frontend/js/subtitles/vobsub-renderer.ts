import { overlay } from "../core/dom.js";
import { areSubtitleAnnotationsVisible } from "./display-text.js";
import { state } from "../core/state.js";
import { ankiSubtitleHighlighter } from "../highlighter/anki-highlighter.js";
import type { SubtitleComprehensionLevel } from "./comprehension-level.js";
import { analyzeSubtitle, clearSubtitleOverlay, renderTextOverlay, updateSubtitleComprehensionBadge } from "./subtitles.js";
import { colorVobSub } from "./vobsub-colors.js";
import { createVobSubTextLayer, matchVobSubText, type Picture } from "./vobsub-text.js";
import { decodeVobSub } from "./vobsub.js";

export function createVobSubRenderer(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D,
    cues: Picture[], signal: AbortSignal) {
    const text = createVobSubTextLayer(canvas, signal);
    let matches = matchVobSubText(cues, state.subtitles);
    let previous: number[] = [];
    let buffer: HTMLCanvasElement | undefined;

    function paint(cue: Picture, pixels: ReturnType<typeof decodeVobSub>, first: boolean) {
        const image = new ImageData(pixels, cue.width, cue.height);
        if (first) {
            context.putImageData(image, cue.x, cue.y);
            return;
        }
        // putImageData would erase earlier captions under transparent pixels.
        buffer ??= document.createElement("canvas");
        buffer.width = cue.width;
        buffer.height = cue.height;
        const surface = buffer.getContext("2d");
        if (!surface) throw new Error("Canvas unavailable");
        surface.putImageData(image, 0, 0);
        context.drawImage(buffer, cue.x, cue.y);
    }

    function draw(time: number, refresh: boolean) {
        const active: number[] = [];
        for (let i = 0; i < cues.length && cues[i].start <= time; i++) {
            // A packet without a stop command is replaced by the next picture.
            const end = Number.isFinite(cues[i].end) ? cues[i].end : cues[i + 1]?.start ?? Infinity;
            if (time < end) active.push(i);
        }
        if (!refresh && previous.length === active.length && active.every((id, i) => previous[i] === id)) return;
        previous = active;
        context.clearRect(0, 0, canvas.width, canvas.height);
        const visible = new Set<Picture>();
        // Bitmap glyphs cannot be edited. Keep unmatched pictures even on partially transcribed tracks.
        const usePlayerText = !areSubtitleAnnotationsVisible();
        const textIndices: number[] = [];
        let first = true;
        let level: SubtitleComprehensionLevel | null = null;
        let priority = -1;
        for (const id of active) {
            const cue = cues[id];
            const index = matches[id];
            const subtitle = state.subtitles[index];
            if (subtitle && usePlayerText) {
                textIndices.push(index);
                continue;
            }
            if (subtitle) {
                const analysis = analyzeSubtitle(subtitle.text, ankiSubtitleHighlighter);
                if (!analysis.display || ankiSubtitleHighlighter.canAnalyze(analysis.display)) {
                    const rank = Number(cue.width >= cue.height);
                    if (analysis.level && rank >= priority) {
                        priority = rank;
                        level = analysis.level;
                    }
                    if (!analysis.visible) continue;
                }
            }
            const pixels = decodeVobSub(cue);
            if (subtitle) {
                visible.add(cue);
                const rows = text.show(cue, pixels, subtitle, index);
                colorVobSub(cue, pixels, rows, subtitle.text, ankiSubtitleHighlighter);
            }
            paint(cue, pixels, first);
            first = false;
        }
        text.retain(visible);
        if (textIndices.length) {
            renderTextOverlay({
                overlay,
                cues: textIndices.map(index => state.subtitles[index]),
                cueIndices: textIndices,
                highlighter: ankiSubtitleHighlighter
            });
        } else {
            clearSubtitleOverlay(overlay);
            updateSubtitleComprehensionBadge(level);
        }
    }

    return {
        draw,
        clear: () => text.clear(),
        rematch() {
            matches = matchVobSubText(cues, state.subtitles);
            text.clear();
        }
    };
}
