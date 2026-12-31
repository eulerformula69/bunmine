import { apiJson } from "../core/api.js";
import type { ApiPayload } from "../types/api.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";

const RENEW_MS = 60_000;
const IDLE_MS = 300_000;
let readyUntil = 0;
export const likelyPrewarmed = () => Date.now() < readyUntil;

interface WarmResult extends ApiPayload { ready?: boolean; sourceVersion?: string; }

export function bindFragmentPrewarm(video: HTMLVideoElement, sourceWithoutTracks: () => string) {
    // At most one fetch per minute per actively playing source. No polling timer,
    // unload hook or persistent client lease: nothing to renew when playback stops.
    let session: { key: string; next: number; version?: string } | undefined;
    async function update() {
        const src = video.currentSrc;
        if (!src || src !== video.src || sourceWithoutTracks() !== src) {
            session = undefined;
            return;
        }
        if (document.visibilityState !== "visible" || video.paused || video.ended || video.seeking
            || video.error || video.readyState < 2) return;
        if (Array.from(video.textTracks || []).some(t => ["captions", "subtitles"].includes(t.kind))) return;
        const source = getCurrentVideoPayload();
        if (!source) return; // Local dropped file has not finished uploading.
        const key = src + "|" + JSON.stringify(source);
        if (session?.key !== key) session = { key, next: 0 };
        const attempt = session;
        if (Date.now() < attempt.next) return;
        attempt.next = Infinity; // dedupe events during load; on failure leave W available.
        try {
            const {response, data} = await apiJson<WarmResult>("/asr-prewarm", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...source, sourceVersion: attempt.version }),
            });
            if (session !== attempt || video.src !== src || sourceWithoutTracks() !== src
                || !response.ok || !data.ready || !data.sourceVersion) return;
            attempt.version = data.sourceVersion;
            attempt.next = Date.now() + RENEW_MS;
            readyUntil = Date.now() + IDLE_MS;
        } catch { /* Optional optimization: ordinary manual transcription still works. */ }
    }
    for (const event of ["playing", "timeupdate", "emptied"]) video.addEventListener(event, update);
    document.addEventListener("subtitle-track-changed", update);
    document.addEventListener("visibilitychange", update);
}
