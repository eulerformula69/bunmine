import { extractReadings } from "./vobsub-readings.js";
import { state } from "../core/state.js";
import { rerenderCurrentSubtitleWithAnkiHighlighter } from "../highlighter/anki-highlighter.js";
import { pictureLayout } from "./layout.js";
import { bindBitmapFallback, matchBitmapText } from "./bitmap-playback.js";
import { buildApiUrl } from "../core/api.js";
import { logger } from "../core/logger.js";
import { t } from "../core/translate.js";
import { showToast } from "../player/ui.js";
import { createVobSubRenderer } from "./vobsub-renderer.js";
import { parseVobSub } from "./vobsub.js";

let pending: AbortController | undefined;

export function setVobSub(url?: string | null, hasText = false, usePictureLayout = true) {
    pending?.abort();
    const canvas = document.querySelector<HTMLCanvasElement>("#vobSub");
    if (!canvas) return;
    canvas.hidden = true;
    if (!url) return;

    const controller = new AbortController();
    pending = controller;
    const {signal} = controller;

    const fail = (error: unknown) => {
        if (signal.aborted) return;
        controller.abort();
        canvas.hidden = true;
        logger.warn("VobSub", error);
        showToast(t("vobSubError"), "error", 5000);
    };

    async function read(part: string) {
        const response = await fetch(buildApiUrl(url + part), {signal});
        if (!response.ok) throw new Error("VobSub HTTP " + response.status);
        return response;
    }

    // Wait for the text result before deciding which pictures are missing.
    let finishText: (available: boolean) => void;
    const ready = new Promise<boolean>(resolve => { finishText = resolve; });
    if (!hasText) finishText!(false);
    signal.addEventListener("abort", () => finishText(false), {once: true});

    Promise.all([read("").then(r => r.text()), read("?part=sub").then(r => r.arrayBuffer()), ready])
        .then(([index, bytes, available]) => {
            if (signal.aborted || (available && !usePictureLayout)) return;
            const track = parseVobSub(index, new Uint8Array(bytes));
            const matches = available ? matchBitmapText(track.cues, state.subtitles) : [];
            const missing: number[] = [];
            track.cues.forEach((picture, id) => {
                const cue = state.subtitles[matches[id]];
                if (!cue) {
                    missing.push(id);
                    return;
                }
                const layout = pictureLayout(picture, track, cue.text);
                Object.assign(cue, layout);
                let cached: ReturnType<typeof extractReadings> | undefined;
                cue.readings = () => cached ??= extractReadings(picture, cue.text, layout.writingMode === "vertical-rl");
            });
            if (available) rerenderCurrentSubtitleWithAnkiHighlighter();
            if (!missing.length) return;
            canvas.width = track.width;
            canvas.height = track.height;
            const paint = createVobSubRenderer(canvas, track.cues);
            bindBitmapFallback(track.cues, missing, paint, signal, fail);
        }).catch(fail);
    return finishText!;
}
