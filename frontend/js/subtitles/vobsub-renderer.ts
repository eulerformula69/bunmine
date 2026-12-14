import type { SubtitleOverlayHighlighter } from "./overlay-types.js";
import type { RuntimeSubtitleCue } from "./model.js";
import { colorVobSub } from "./vobsub-colors.js";
import { createVobSubTextLayer, type Picture } from "./vobsub-text.js";
import { decodeVobSub } from "./vobsub.js";

export function createVobSubRenderer(canvas: HTMLCanvasElement, context: CanvasRenderingContext2D,
    cues: Picture[], signal: AbortSignal) {
    const text = createVobSubTextLayer(canvas, signal);
    const visible = new Set<Picture>();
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

    return {
        cues,
        begin() {
            context.clearRect(0, 0, canvas.width, canvas.height);
            visible.clear();
        },
        paint(id: number, subtitle: RuntimeSubtitleCue | undefined, index: number, first: boolean,
            highlighter: SubtitleOverlayHighlighter) {
            const cue = cues[id];
            const pixels = decodeVobSub(cue);
            if (subtitle) {
                visible.add(cue);
                const rows = text.show(cue, pixels, subtitle, index);
                colorVobSub(cue, pixels, rows, subtitle.text, highlighter);
            }
            paint(cue, pixels, first);
        },
        finish: () => text.retain(visible),
        clear: () => text.clear()
    };
}
