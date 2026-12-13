import { buildApiUrl } from "../core/api.js";
import { video } from "../core/dom.js";
import { logger } from "../core/logger.js";
import { state } from "../core/state.js";
import { t } from "../core/translate.js";
import { getAdjustedPlaybackTime } from "../player/playback-loop.js";
import { showToast } from "../player/ui.js";
import { decodeVobSub, parseVobSub } from "./vobsub.js";

let pending: AbortController | undefined;
let preferBitmap = true;

export function setVobSub(url?: string | null, hasText = false) {
    pending?.abort();
    const canvas = document.querySelector<HTMLCanvasElement>("#vobSub");
    const toggle = document.querySelector<HTMLButtonElement>("#vobSubToggle");
    if (!canvas || !toggle) return;
    canvas.hidden = toggle.hidden = true;
    if (!url) return;

    const controller = new AbortController();
    pending = controller;
    const {signal} = controller;

    const fail = (error: unknown) => {
        if (signal.aborted) return;
        controller.abort();
        canvas.hidden = toggle.hidden = true;
        logger.warn("VobSub", error);
        showToast(t("vobSubError"), "error", 5000);
    };

    async function read(part: string) {
        const response = await fetch(buildApiUrl(url + part), {signal});
        if (!response.ok) throw new Error("VobSub HTTP " + response.status);
        return response;
    }

    Promise.all([read("").then(r => r.text()), read("?part=sub").then(r => r.arrayBuffer())])
        .then(([index, bytes]) => {
            if (signal.aborted) return;
            const track = parseVobSub(index, new Uint8Array(bytes));
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Canvas unavailable");
            canvas.width = track.width;
            canvas.height = track.height;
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
                context.clearRect(0, 0, canvas.width, canvas.height);
                if (current < 0) return;
                const cue = track.cues[current];
                try {
                    const image = new ImageData(decodeVobSub(cue), cue.width, cue.height);
                    context.putImageData(image, cue.x, cue.y);
                } catch (error) {
                    fail(error);
                }
            };

            const updateMode = () => {
                canvas.hidden = hasText && !preferBitmap;
                toggle.setAttribute("aria-pressed", String(!canvas.hidden));
                draw();
            };
            toggle.title = t("vobSubToggle");
            toggle.hidden = !hasText;
            toggle.addEventListener("click", () => {
                preferBitmap = !preferBitmap;
                updateMode();
            }, {signal});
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
}
