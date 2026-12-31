import { state } from "../core/state.js";
import { bindSubtitleViewport } from "../subtitles/layout.js";
import { bindManualCardUpdate } from "./manual-card-update.js";
import { ankiMediaController } from "./controllers.js";
import { t } from "../core/translate.js";
import { showToast } from "./ui.js";
import { bindPlayerShell } from "./shell-bindings.js";

import { overlay,controls,dropzone,multiInput,playPause,progress,toggleBtn,video,videoContainer,videoPickerCancelBtn,videoPickerModal,volume } from "../core/dom.js";

import { handleFiles } from "../video/video.js";

import { bindPlayerHotkeys } from "./hotkeys.js";
import { adjustPlaybackVolume } from "./volume-control.js";

import { seekBySeconds,stepFrame,toggleFullscreenMode } from "./ui.js";

import { seekBySubtitle } from "../subtitles/subtitles-sidebar.js";

import { playMedia } from "../video/media-playback.js";
import { installLocalMediaRecovery } from "../video/local-media-recovery.js";

import { focusSubtitleWordSearch,replayCurrentSubtitle } from "../subtitles/sidebar-actions.js";

import { createTimeupdateLoop } from "./timeupdate-loop.js";

import { refreshHighlightWords } from "./highlight-refresh.js";

import { bindPlayerEvents } from "./event-bindings.js";

import { startPlayer } from "./startup.js";

import { bindFragment } from "./fragment.js";
import { bindScenes } from "./scenes.js";
import { bindFragmentPrewarm } from "./fragment-prewarm.js";
import { sourceWithoutExternalSubtitles } from "../subtitles/playback-tracks.js";
import { candidateLoop, candidatePanel } from "./candidate-bindings.js";

const fragment = bindFragment(video, candidateLoop, {
    controller: ankiMediaController,
    leaveReview: candidatePanel.leaveReview,
    refresh: candidatePanel.refresh
});
bindScenes(video, fragment);
bindFragmentPrewarm(video, sourceWithoutExternalSubtitles);
bindSubtitleViewport(video, overlay);

bindPlayerShell({
    video,
    volume,
    dropzone,
    videoContainer,
    multiInput,
    playPause,
    progress,
    controls,
    videoPickerModal,
    videoPickerCancelButton: videoPickerCancelBtn,
    handleFiles,
});

bindPlayerHotkeys({
    seekBySeconds,
    adjustVolume: direction => adjustPlaybackVolume(video, volume, direction),
    seekBySubtitle: direction => {
        if (!state.subtitles.length) return seekBySeconds(direction * 5);
        seekBySubtitle(direction);
    },
    toggleFullscreen: toggleFullscreenMode,
    stepFrame,
    togglePlayback: () => video.paused ? void playMedia(video) : video.pause(),
    replaySubtitle: () => fragment.active() || !state.subtitles.length ? fragment.replay() : replayCurrentSubtitle(),
    focusSearch: focusSubtitleWordSearch,
    toggleSubtitles: () => toggleBtn.click(),
});

const updatePlayback = createTimeupdateLoop();
video.addEventListener("timeupdate", updatePlayback);
// A subtitle request can finish after the initial seek while the player is paused.
document.addEventListener("subtitle-track-changed", () => {
    if (video.readyState >= 1 && state.subtitles.length) updatePlayback();
});
installLocalMediaRecovery({ media: video });

document.getElementById("refreshAnkiHighlighterBtn")?.addEventListener("click", refreshHighlightWords);

bindManualCardUpdate(ankiMediaController, t, showToast);

bindPlayerEvents();

window.addEventListener("load", startPlayer, {once: true});
