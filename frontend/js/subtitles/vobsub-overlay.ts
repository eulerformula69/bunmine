import { buildApiUrl } from "../core/api.js";
import { video } from "../core/dom.js";
import { logger } from "../core/logger.js";
import { state } from "../core/state.js";
import { t } from "../core/translate.js";
import { getAdjustedPlaybackTime } from "../player/playback-loop.js";
import { showToast } from "../player/ui.js";
import { createVobSubTextLayer, matchVobSubText } from "./vobsub-text.js";
import { decodeVobSub, parseVobSub } from "./vobsub.js";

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
            const text = createVobSubTextLayer(canvas, signal);
            let matches = matchVobSubText(track.cues, state.subtitles);
            let previous = -1;

            const draw = () => {
                if (canvas.hidden || signal.aborted) return;
                const time = getAdjustedPlaybackTime(video, state.globalSubDelay);
                let current = -1;
                for (let i = 0; i < track.cues.length && track.cues[i].start <= time; i++) {
                    current = i;
                }
                if (current >= 0 && track.cues[current].end <= time) current = -1;
                if (current === previous) return;
                previous = current;
                text.clear();
                context.clearRect(0, 0, canvas.width, canvas.height);
                if (current < 0) return;
                const cue = track.cues[current];
                try {
                    const pixels = decodeVobSub(cue);
                    context.putImageData(new ImageData(pixels, cue.width, cue.height), cue.x, cue.y);
                    const index = matches[current];
                    if (index >= 0) text.show(cue, pixels, state.subtitles[index], index);
                } catch (error) {
                    fail(error);
                }
            };

            refreshText = () => {
                if (signal.aborted) return;
                matches = matchVobSubText(track.cues, state.subtitles);
                previous = -1;
                draw();
            };
            const updateMode = () => {
                canvas.hidden = hasText && !toggle.checked;
                if (canvas.hidden) {
                    text.clear();
                    previous = -1;
                }
                draw();
            };
            toggle.checked = !hasText || preferBitmap;
            row.hidden = !hasText;
            toggle.addEventListener("change", updateMode, {signal});
            for (const event of ["seeking", "seeked", "timeupdate"]) {
                video.addEventListener(event, draw, {signal});
            }
            document.getElementById("globalSubDelay")?.addEventListener("input", draw, {signal});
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
    return () => refreshText?.();
}
