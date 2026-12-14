import { bindBitmapTrack } from "./bitmap-playback.js";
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
    const toggle = document.querySelector<HTMLInputElement>("#originalSubtitleStyle");
    if (!canvas || !toggle) return;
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

    let refreshText: ((available: boolean) => void) | undefined;
    Promise.all([read("").then(r => r.text()), read("?part=sub").then(r => r.arrayBuffer())])
        .then(([index, bytes]) => {
            if (signal.aborted) return;
            const track = parseVobSub(index, new Uint8Array(bytes));
            const context = canvas.getContext("2d");
            if (!context) throw new Error("Canvas unavailable");
            canvas.width = track.width;
            canvas.height = track.height;
            const renderer = createVobSubRenderer(canvas, context, track.cues, signal);
            refreshText = bindBitmapTrack(renderer, canvas, toggle, hasText, signal, fail, usePictureLayout);
        }).catch(fail);
    return (available = hasText) => {
        if (signal.aborted) return;
        hasText = available;
        refreshText?.(available);
    };
}
