import { releasePlaybackSource } from "./playback-source.js";
import { detectSubtitleFormat } from "../subtitles/format-detection.js";
import { loadSubtitleTracks } from "../subtitles/playback-tracks.js";
import { state } from "../core/state.js";

import { saveLibraryWatchProgress } from "./progress.js";

import { resetEpisodeNavigation } from "../player/episode-navigation.js";

import { dropzone,video } from "../core/dom.js";

import { uploadVideoInBackground } from "./upload.js";

import { prefetchRuntimeStatusesForAllSubtitles } from "../player/controllers.js";

export async function handleFiles(files: FileList | File[] | null) {
    if (!files) return;
    let videoFile: File | null = null;
    let subtitleFile: File | null = null;

    for (const file of Array.from(files)) {
        if (detectSubtitleFormat({ filename: file.name }) !== "unknown") {
            subtitleFile = file;
        } else if (file.type.startsWith("video")) {
            videoFile = file;
        }
    }

    if (!videoFile && !subtitleFile) return;
    const nextSrc = videoFile ? URL.createObjectURL(videoFile) : video.src;
    if (await loadSubtitleTracks(subtitleFile ?? {}, nextSrc) === "cancelled") return;
    if (videoFile) {
        state.currentVideoFile = null;
        await saveLibraryWatchProgress({ force: true, skipAutoCompletePrompt: true });
        state.currentLibraryEpisodeId = null;
        state.currentLibraryVideoFileId = null;
        state.currentLibrarySubtitleFileId = null;
        resetEpisodeNavigation();
        releasePlaybackSource();
        video.src = nextSrc;
        dropzone.classList.add("hidden");

        uploadVideoInBackground(videoFile, subtitleFile);
    }

    requestAnimationFrame(() => {
        prefetchRuntimeStatusesForAllSubtitles({ silent: true });
    });
}
