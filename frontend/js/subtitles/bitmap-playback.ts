import { video } from "../core/dom.js";
import { state } from "../core/state.js";
import { getAdjustedPlaybackTime } from "../player/playback-loop.js";
import type { RuntimeSubtitleCue } from "./model.js";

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

// Run the frame clock only for pictures without a transcription.
export function bindBitmapFallback(
    cues: BitmapTiming[], missing: number[], paint: (ids: number[]) => void,
    signal: AbortSignal, fail: (error: unknown) => void
) {
    let previous: number[] = [];
    function drawFrame(time: number, refresh: boolean) {
        const active: number[] = [];
        for (const id of missing) {
            if (cues[id].start > time) break;
            // Even a transcribed picture ends a previous packet with no stop command.
            const end = Number.isFinite(cues[id].end) ? cues[id].end : cues[id + 1]?.start ?? Infinity;
            if (time < end) active.push(id);
        }
        if (!refresh && previous.length === active.length && active.every((id, i) => previous[i] === id)) return;
        previous = active;
        paint(active);
    }

    const draw = (refresh = false) => {
        if (signal.aborted) return;
        try {
            drawFrame(getAdjustedPlaybackTime(video, state.globalSubDelay), refresh);
        } catch (error) {
            fail(error);
        }
    };

    const syncTime = () => draw();
    for (const event of ["seeking", "seeked", "timeupdate"]) {
        video.addEventListener(event, syncTime, {signal});
    }
    document.getElementById("globalSubDelay")?.addEventListener("input", syncTime, {signal});
    draw(true);
    // Short cues can start and end between two timeupdate events.
    if (video.requestVideoFrameCallback && !signal.aborted) {
        const frame = () => {
            draw();
            if (!signal.aborted) id = video.requestVideoFrameCallback(frame);
        };
        let id = video.requestVideoFrameCallback(frame);
        signal.addEventListener("abort", () => video.cancelVideoFrameCallback(id), {once: true});
    }
}
