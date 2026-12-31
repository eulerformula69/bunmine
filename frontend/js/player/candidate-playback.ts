import { MiningCandidate } from "./candidate-model.js";

import { video } from "../core/dom.js";

import { candidateApi } from "./candidate-api.js";

import { getCurrentVideoPayload } from "../video/media-payload.js";

import { saveLibraryWatchProgress } from "../video/progress.js";

import { apiJson,getApiErrorMessage } from "../core/api.js";

import { LibraryPlaybackPayload } from "../types/runtime-types.js";

import { loadLibraryEpisodePlayback,restoreSelectedVideoFromServer } from "../video/playback-restore.js";

import { state } from "../core/state.js";

import { resetEpisodeNavigation } from "./episode-navigation.js";

import { VideoListResponse } from "../types/api.js";

import { t } from "../core/translate.js";

export async function playCandidateSource(candidate: MiningCandidate): Promise<MiningCandidate> {
    video.pause();
    candidate = await candidateApi.source(candidate.id);
    const payload = candidate.snapshot.videoPayload;
    if (JSON.stringify(payload) !== JSON.stringify(getCurrentVideoPayload())) {
        await saveLibraryWatchProgress({ force: true, skipAutoCompletePrompt: true });
        if ("videoFileId" in payload && candidate.episode_id) {
            const { response, data } = await apiJson<LibraryPlaybackPayload>(
                `/library/episodes/${candidate.episode_id}/playback`
            );
            if (!response.ok || data.error) throw new Error(getApiErrorMessage(data));
            await loadLibraryEpisodePlayback({ ...data, videoFileId: payload.videoFileId,
                videoUrl: `/library/file/${payload.videoFileId}`, currentTimeSeconds: candidate.snapshot.kind === "asr-fragment"
                    ? data.currentTimeSeconds : candidate.snapshot.audioStart });
        } else if ("filename" in payload) {
            state.currentLibraryEpisodeId = null;
            state.currentLibraryVideoFileId = null;
            state.currentLibrarySubtitleFileId = null;
            resetEpisodeNavigation();
            const { data } = await apiJson<VideoListResponse>("/videos");
            const info = data.videos?.find((item) => item.filename === payload.filename);
            if (!info) throw new Error(t("candidateSourceMissing"));
            await restoreSelectedVideoFromServer(info);
        } else {
            throw new Error(t("candidateEpisodeMissing"));
        }
    }
    if (video.readyState < 1) {
        await new Promise<void>((resolve, reject) => {
            const cleanup = () => {
                clearTimeout(timer);
                video.removeEventListener("loadedmetadata", ready);
                video.removeEventListener("error", failed);
            };
            const ready = () => { cleanup(); resolve(); };
            const failed = () => { cleanup(); reject(new Error(t("candidateVideoFailed"))); };
            const timer = setTimeout(failed, 15000);
            video.addEventListener("loadedmetadata", ready, { once: true });
            video.addEventListener("error", failed, { once: true });
        });
    }
    // The review loop seeks directly to audioStart after the source is ready.
    return candidate;
}
