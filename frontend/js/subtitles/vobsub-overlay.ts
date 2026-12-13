import { buildApiUrl } from "../core/api.js";
import { video } from "../core/dom.js";
import { logger } from "../core/logger.js";
import { state } from "../core/state.js";
import { t } from "../core/translate.js";
import { getAdjustedPlaybackTime } from "../player/playback-loop.js";
import { showToast } from "../player/ui.js";
import { ankiSubtitleHighlighter, rerenderCurrentSubtitleWithAnkiHighlighter } from "../highlighter/anki-highlighter.js";
import { analyzeSubtitle, setBitmapRenderer, updateSubtitleComprehensionBadge } from "./subtitles.js";
import { colorVobSub } from "./vobsub-colors.js";
import { createVobSubTextLayer, matchVobSubText, type VobSubLine } from "./vobsub-text.js";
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
            let rows: VobSubLine[] | undefined;

            const clearLines = () => {
                text.clear();
                rows = undefined;
            };

            const draw = (refresh = false) => {
                if (canvas.hidden || signal.aborted) return;
                const time = getAdjustedPlaybackTime(video, state.globalSubDelay);
                let current = -1;
                for (let i = 0; i < track.cues.length && track.cues[i].start <= time; i++) {
                    current = i;
                }
                if (current >= 0 && track.cues[current].end <= time) current = -1;
                if (!refresh && current === previous) return;
                if (current !== previous) clearLines();
                previous = current;
                updateSubtitleComprehensionBadge(null);
                context.clearRect(0, 0, canvas.width, canvas.height);
                if (current < 0) return;
                const cue = track.cues[current];
                try {
                    const pixels = decodeVobSub(cue);
                    const index = matches[current];
                    const subtitle = state.subtitles[index];
                    if (subtitle) {
                        const analysis = analyzeSubtitle(subtitle.text, ankiSubtitleHighlighter);
                        // Missing analysis is not evidence that every word is known.
                        if (!analysis.display || ankiSubtitleHighlighter.canAnalyze(analysis.display)) {
                            updateSubtitleComprehensionBadge(analysis.level);
                            if (!analysis.visible) return clearLines();
                        }
                        rows ??= text.show(cue, pixels, subtitle, index);
                        colorVobSub(cue, pixels, rows, subtitle.text, ankiSubtitleHighlighter);
                    }
                    context.putImageData(new ImageData(pixels, cue.width, cue.height), cue.x, cue.y);
                } catch (error) {
                    fail(error);
                }
            };

            refreshText = () => {
                if (signal.aborted) return;
                matches = matchVobSubText(track.cues, state.subtitles);
                clearLines();
                draw(true);
            };
            const restoreText = () => {
                setBitmapRenderer();
                clearLines();
                previous = -1;
                rerenderCurrentSubtitleWithAnkiHighlighter();
            };
            signal.addEventListener("abort", restoreText, {once: true});
            const updateMode = () => {
                canvas.hidden = hasText && !toggle.checked;
                if (canvas.hidden) return restoreText();
                setBitmapRenderer(() => draw(true));
                draw(true);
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
    return () => refreshText?.();
}
