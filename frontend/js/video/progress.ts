import { logger } from "../core/logger.js";
import { LibraryProgressPayload } from "../types/runtime-types.js";
import { video } from "../core/dom.js";

import { state } from "../core/state.js";

import { t } from "../core/translate.js";
import { showActionToast,showToast } from "../player/ui.js";

import { apiJson,buildApiUrl,getApiErrorMessage } from "../core/api.js";

export const LIBRARY_AUTO_COMPLETE_MIN_WATCHED_RATIO = 0.75;

export const LIBRARY_AUTO_COMPLETE_POSITION_RATIO = 0.92;

export const LIBRARY_AUTO_COMPLETE_ENDING_RATIO = 0.05;

export const LIBRARY_AUTO_COMPLETE_ENDING_MAX_SECONDS = 90;

export const libraryProgressLastSentAtMsState = { value: 0 };

export const libraryProgressLastVideoTimeState = { value: 0 };

export const libraryProgressSaveInFlightState = { value: false };

export const libraryAutoCompletePromptEpisodeIdState: { value: string | number | null } = { value: null };

export const libraryAutoCompleteDismissedEpisodeIdState: { value: string | number | null } = { value: null };

export function resetLibraryProgressTracking(epoch?: number, startTime?: number) {
    generation++;
    progressEpoch = epoch;
    idlePosition = startTime;
    sequence = 0;
    sessionWatchedSeconds = 0;
    superseded = false;
    completionPending = false;
    reachedEnd = false;
    accumulated = 0;
    playing = false;
    anchor = undefined;
    libraryProgressLastSentAtMsState.value = 0;
    libraryProgressLastVideoTimeState.value = Number.isFinite(video.currentTime)
        ? video.currentTime
        : 0;
    libraryAutoCompletePromptEpisodeIdState.value = null;
    libraryAutoCompleteDismissedEpisodeIdState.value = null;
}

let idlePosition: number | undefined;
let playing = false;
let accumulated = 0;
let generation = 0;
let anchor: number | undefined;
let progressEpoch: number | undefined;
let sequence = 0;
let sessionWatchedSeconds = 0;
let superseded = false;
let completionPending = false;

function snapshot() {
    if (!progressEpoch) return {};
    return { progressEpoch, sequence: ++sequence, sessionWatchedSeconds };
}

interface ProgressJob {
    snapshot: ReturnType<typeof snapshot>;
    currentTime: number;
    duration: number | null;
    completed: boolean;
    delta: number;
    version: number;
    skip: boolean;
    done: Promise<LibraryProgressPayload["progress"] | null>;
}
const queues = new Map<string, ProgressJob>();
const waiting = new Map<string, ProgressJob>();
let reachedEnd = false;

function sample() {
    const delta = video.currentTime - libraryProgressLastVideoTimeState.value;
    if (playing && !video.seeking && anchor === undefined && delta > 0 && delta <= 15) {
        accumulated += delta;
        sessionWatchedSeconds += delta;
    }
    libraryProgressLastVideoTimeState.value = video.currentTime;
}

export function setStudyAnchor(time?: number) {
    sample();
    anchor = time;
    playing = false;
}

export function shouldPromptLibraryAutoComplete(progress: LibraryProgressPayload["progress"]) {
    if (!state.currentLibraryEpisodeId || !progress) return false;
    if (progress.completed) return false;
    if (libraryAutoCompletePromptEpisodeIdState.value === state.currentLibraryEpisodeId) return false;
    if (libraryAutoCompleteDismissedEpisodeIdState.value === state.currentLibraryEpisodeId) return false;

    const duration = Number(progress.duration_seconds ?? video.duration ?? 0);
    const currentTime = Number(progress.current_time_seconds ?? video.currentTime ?? 0);
    const watchedSeconds = Number(progress.watched_seconds ?? 0);

    if (!Number.isFinite(duration) || duration <= 0) return false;
    if (!Number.isFinite(currentTime) || currentTime <= 0) return false;
    if (!Number.isFinite(watchedSeconds) || watchedSeconds <= 0) return false;

    const watchedRatio = watchedSeconds / duration;
    const positionRatio = currentTime / duration;
    const remainingSeconds = Math.max(0, duration - currentTime);
    const endingThresholdSeconds = Math.min(
        LIBRARY_AUTO_COMPLETE_ENDING_MAX_SECONDS,
        duration * LIBRARY_AUTO_COMPLETE_ENDING_RATIO
    );

    const watchedEnough = watchedRatio >= LIBRARY_AUTO_COMPLETE_MIN_WATCHED_RATIO;
    const nearEnd =
        positionRatio >= LIBRARY_AUTO_COMPLETE_POSITION_RATIO ||
        remainingSeconds <= endingThresholdSeconds;

    return watchedEnough && nearEnd;
}

export function maybePromptLibraryAutoComplete(progress: LibraryProgressPayload["progress"]) {
    if (!shouldPromptLibraryAutoComplete(progress)) return;

    libraryAutoCompletePromptEpisodeIdState.value = state.currentLibraryEpisodeId;

    showActionToast(
        t("libraryAutoCompleteQuestion"),
        [
            {
                label: t("libraryAutoCompleteConfirm"),
                onClick: async () => {
                    try {
                        await saveLibraryWatchProgress({
                            force: true,
                            completed: true,
                            skipAutoCompletePrompt: true,
                            rethrowErrors: true
                        });
                        showToast(t("libraryAutoCompleteSaved"), "success", 3000);
                    } catch (err) {
                        showToast(
                            t("libraryAutoCompleteSaveFailed", { message: (err instanceof Error ? err.message : String(err)) }),
                            "error",
                            6000
                        );
                    }
                }
            },
            {
                label: t("libraryAutoCompleteDismiss"),
                onClick: () => {
                    libraryAutoCompleteDismissedEpisodeIdState.value = state.currentLibraryEpisodeId;
                }
            }
        ],
        "info",
        0
    );
}

export async function saveLibraryWatchProgress({
    force = false,
    completed = false,
    skipAutoCompletePrompt = false,
    rethrowErrors = false
} = {}) {
    if (!state.currentLibraryEpisodeId) return null;
    if (!Number.isFinite(video.currentTime)) return null;
    if (idlePosition !== undefined && !completed) return null;
    if (superseded) {
        if (rethrowErrors) throw new Error(t("progressSuperseded"));
        return null;
    }

    const now = Date.now();

    if (!force && now - libraryProgressLastSentAtMsState.value < 10000) {
        return null;
    }

    sample();
    const episode = String(state.currentLibraryEpisodeId);
    const version = generation;
    const study = anchor !== undefined;
    if (study) completed = false;
    completionPending ||= completed;
    const currentTime = anchor ?? video.currentTime;
    const duration = Number.isFinite(video.duration) ? video.duration : null;
    libraryProgressLastSentAtMsState.value = now;
    const previous = queues.get(episode);
    const skip = study || skipAutoCompletePrompt;
    const queued = waiting.get(episode);
    try {
        if (queued && queued.version === version) {
            queued.snapshot = snapshot();
            queued.currentTime = currentTime;
            queued.duration = duration;
            queued.completed ||= completed;
            queued.skip = skip;
            queued.delta += accumulated;
            accumulated = 0;
            return await queued.done;
        }
        const job: ProgressJob = {
            snapshot: snapshot(),
            currentTime, duration, completed, version, delta: accumulated, skip,
            done: Promise.resolve(null)
        };
        accumulated = 0;
        queues.set(episode, job);
        if (previous) waiting.set(episode, job);
        job.done = sendProgress(episode, job, previous);
        return await job.done;
    } catch (error) {
        if (rethrowErrors) throw error;
        return null;
    }
}

async function sendProgress(episode: string, job: ProgressJob, previous?: ProgressJob) {
    if (previous) await previous.done.catch(() => null);
    if (waiting.get(episode) === job) waiting.delete(episode);
    libraryProgressSaveInFlightState.value = true;
    const { currentTime, duration, completed, delta: watchedDelta, version, skip } = job;

    try {
        const { response, data } = await apiJson<LibraryProgressPayload>(
            `/library/episodes/${encodeURIComponent(episode)}/progress`,
            {
                method: "POST",
                signal: AbortSignal.timeout(10000),
                headers: {
                    "Content-Type": "application/json"
                },
                body: JSON.stringify({
                    ...job.snapshot,
                    currentTimeSeconds: currentTime,
                    durationSeconds: duration,
                    watchedDeltaSeconds: watchedDelta,
                    completed
                })
            }
        );

        if (response.status === 409 && version === generation && !superseded) {
            superseded = true;
            showToast(t("progressSuperseded"), "warning", 9000);
        }
        if (!response.ok || data.error) {
            throw new Error(getApiErrorMessage(data, "Could not save watch progress"));
        }

        if (completed && version === generation) completionPending = false;
        if (version === generation && episode === String(state.currentLibraryEpisodeId) && anchor === undefined && !skip && !completed) {
            maybePromptLibraryAutoComplete(data.progress);
        }

        return data.progress || null;
    } catch (err) {
        const next = waiting.get(episode);
        if (next && next.version === version) next.delta += watchedDelta;
        else if (version === generation) accumulated += watchedDelta;
        logger.warn("Could not save library watch progress:", err);
        throw err;
    } finally {
        if (queues.get(episode) === job) queues.delete(episode);
        libraryProgressSaveInFlightState.value = queues.size > 0;
    }
}

export function installLibraryProgressListeners() {
    video.addEventListener("scrub-start", () => {
        sample();
        playing = false;
    });
    video.addEventListener("playing", () => {
        idlePosition = undefined;
        libraryProgressLastVideoTimeState.value = video.currentTime;
        playing = anchor === undefined;
    });
    video.addEventListener("seeking", () => {
        playing = false;
        reachedEnd = false;
    });
    video.addEventListener("seeked", () => {
        // Restoring the saved position must not claim progress from another device.
        if (idlePosition !== undefined && Math.abs(video.currentTime - idlePosition) >= 0.1) {
            idlePosition = undefined;
        }
        libraryProgressLastVideoTimeState.value = video.currentTime;
        playing = !video.paused && !video.ended && video.currentTime < video.duration && anchor === undefined;
        if (anchor === undefined) void saveLibraryWatchProgress({ force: true });
    });
    video.addEventListener("timeupdate", () => {
        if (!state.currentLibraryEpisodeId || video.paused || anchor !== undefined) return;
        sample();

        saveLibraryWatchProgress();
    });

    video.addEventListener("pause", () => {
        if (video.dataset.scrubbing || video.readyState === 0 || anchor !== undefined) return;
        reachedEnd = video.ended && playing && !video.seeking && anchor === undefined;
        sample();
        playing = false;
        saveLibraryWatchProgress({ force: true });
    });

    video.addEventListener("ended", () => {
        if (anchor !== undefined || (!playing && !reachedEnd)) return;
        reachedEnd = false;
        saveLibraryWatchProgress({
            force: true,
            completed: true
        });
    });

    function flush() {
        if (idlePosition !== undefined) return;
        if (!state.currentLibraryEpisodeId || superseded || !progressEpoch || video.readyState === 0) return;

        sample();
        const currentTime = anchor ?? video.currentTime;
        const duration = Number.isFinite(video.duration) ? Number(video.duration) : null;
        const payload = JSON.stringify({
            ...snapshot(),
            currentTimeSeconds: currentTime,
            durationSeconds: duration,
            completed: completionPending
        });

        const url = buildApiUrl(`/library/episodes/${encodeURIComponent(state.currentLibraryEpisodeId)}/progress`);
        const body = new Blob([payload], { type: "application/json" });
        if (!navigator.sendBeacon?.(url, body)) {
            void fetch(url, { method: "POST", body, keepalive: true })
                .catch(error => logger.warn("Progress flush failed", error));
        }
    }
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) flush();
    });
    window.addEventListener("online", () => {
        if (video.readyState > 0) void saveLibraryWatchProgress({ force: true });
    });
}

installLibraryProgressListeners();
