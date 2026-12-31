import { loadSubtitleTracks } from "../subtitles/playback-tracks.js";
import { logger } from "../core/logger.js";
import { apiJson,getApiErrorMessage } from "../core/api.js";

import { CurrentVideoResponse } from "../types/api.js";

import { t } from "../core/translate.js";
import { showToast } from "../player/ui.js";

import { state } from "../core/state.js";
import { video } from "../core/dom.js";

import { prefetchRuntimeStatusesForAllSubtitles } from "../player/controllers.js";

export async function uploadVideoInBackground(videoFile: File, subtitleFile: File | null = null): Promise<void> {
    const sourceUrl = video.src;
    const form = new FormData();
    form.append("videoFile", videoFile);

    try {
        const { data } = await apiJson<CurrentVideoResponse>("/upload-video", {
            method: "POST",
            body: form
        });

        if (data.error) {
            logger.error("Server upload error:", data.error);
            showToast(t("toastVideoUploadFailed", { message: getApiErrorMessage(data) }), "error", 5000);
            return;
        }

        if (!data.filename) return;

        // A slow upload finishing after an episode switch must not rebind the player.
        if (video.src === sourceUrl) state.currentVideoFile = data.filename;
        if (subtitleFile) {
            await uploadSubtitleInBackground(subtitleFile, data.filename);
        }

    } catch (e) {
        logger.error("Upload failed:", e);
        showToast(t("toastVideoUploadFailed", { message: (e instanceof Error ? e.message : String(e)) }), "error", 5000);
    }
}

export async function uploadSubtitleInBackground(subtitleFile: File, videoFilename: string): Promise<void> {
    const form = new FormData();

    form.append("subtitleFile", subtitleFile);
    form.append("videoFilename", videoFilename);

    try {
        const { data } = await apiJson<CurrentVideoResponse>("/upload-subtitle", {
            method: "POST",
            body: form
        });

        if (data.error) {
            logger.error("Subtitle upload error:", data.error);
            showToast(t("toastSubtitleUploadFailed", { message: getApiErrorMessage(data) }), "error", 5000);
            return;
        }

        logger.info("Subtitle uploaded:", data.filename);

    } catch (err) {
        logger.error("Subtitle upload failed:", err);
        showToast(t("toastSubtitleUploadFailed", { message: (err instanceof Error ? err.message : String(err)) }), "error", 5000);
    }
}

export async function restoreSubtitleFromServer(subtitleFilename: string): Promise<void> {
    try {
        const result = await loadSubtitleTracks({
            subtitleUrl: `/subtitle/${encodeURIComponent(subtitleFilename)}`
        });
        if (result === "cancelled") return;

        requestAnimationFrame(() => {
            prefetchRuntimeStatusesForAllSubtitles({ silent: true });
        });

        showToast(t("toastVideoAndSubtitlesRestored"), "info", 2500);
    } catch (err) {
        logger.error("Could not restore subtitles:", err);
        showToast(t("toastVideoRestoredSubtitlesFailed"), "error", 5000);
    }
}
