import { buildApiUrl } from "../core/api.js";
import { video } from "../core/dom.js";
import { logger } from "../core/logger.js";
import { state } from "../core/state.js";
import { t } from "../core/translate.js";
import { getAdjustedPlaybackTime } from "../player/playback-loop.js";
import { showToast } from "../player/ui.js";
import { rerenderCurrentSubtitleWithAnkiHighlighter } from "../highlighter/anki-highlighter.js";
import { setBitmapRenderer } from "./subtitles.js";
import { createVobSubRenderer } from "./vobsub-renderer.js";
import { parseVobSub } from "./vobsub.js";

let pending: AbortController | undefined;

export function setVobSub(url?: string | null, hasText = false, preferBitmap = true) {
    pending?.abort();
    const canvas = document.querySelector<HTMLCanvasElement>("#vobSub");
    const toggle = document.querySelector<HTMLInputElement>("#vobSubToggle");
    const row = toggle?.closest<HTMLElement>(".settings-checkbox-row");
    if (!canvas || !toggle || !row) return;
    canvas.hidden = row.hidden = true;
    if (!url) return;

    const controller = new AbortController();
    pending = controller;
    const {signal} = controller;

    const fail = (error: unknown) => {
        if (signal.aborted) return;
        controller.abort();
        canvas.hidden = row.hidden = true;
        logger.warn("VobSub", error);
        showToast(t("vobSubError"), "error", 5000);
    };

    async function read(part: string) {
        const response = await fetch(buildApiUrl(url + part), {signal});
        if (!response.ok) throw new Error("VobSub HTTP " + response.status);
        return response;
    }

    let refreshText: (() => void) | undefined;
    Promise.all([read("").then(r => r.text()), read("?part=sub").then(r => r.arrayBuffer())])
        .then(([index, bytes]) => {
            if (signal.aborted) return;
            const track = parseVobSub(index, new Uint8Array(bytes));
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Canvas unavailable");
            canvas.width = track.width;
            canvas.height = track.height;
            const renderer = createVobSubRenderer(canvas, context, track.cues, signal);
            const draw = (refresh = false) => {
                if (canvas.hidden || signal.aborted) return;
                try {
                    renderer.draw(getAdjustedPlaybackTime(video, state.globalSubDelay), refresh);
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
            refreshText = () => {
                renderer.rematch();
                if (!hasText) {
                    row.hidden = true;
                    toggle.checked = true;
                    updateMode();
                } else {
                    draw(true);
                }
            };
            toggle.checked = !hasText || preferBitmap;
            row.hidden = !hasText;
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
        }).catch(fail);
    return (available = hasText) => {
        if (signal.aborted) return;
        hasText = available;
        refreshText?.();
    };
}
