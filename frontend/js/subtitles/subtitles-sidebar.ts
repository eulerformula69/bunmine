import { showSeekFeedback } from "../player/seek-feedback.js";
import { seekGlobally } from "../video/media-playback.js";
import { clearSearchMatches,initSubtitleSearchPanel } from "./search-controller.js";

import { initSubtitleSidebarResizer,initSubtitleSidebarToggle } from "./sidebar-shell.js";

import { initSubtitleContextDrag } from "./context-drag.js";

import { state } from "../core/state.js";

import { subtitleStep,findSubtitleIndexForPlaybackTime } from "./navigation.js";

import { overlay,video } from "../core/dom.js";

import { renderSubtitleOverlay } from "./subtitles.js";

import { ankiSubtitleHighlighter } from "../highlighter/anki-highlighter.js";

import { renderSubtitles } from "./sidebar-render.js";

// sidebar bootstrap

export function initSubtitleSidebar() {
    initSubtitleSearchPanel();
    initSubtitleSidebarToggle();
    initSubtitleSidebarResizer();
    initSubtitleContextDrag();
}

// navigation

export function seekSubtitleTarget(target: number, step: number): void {
    const before = video.currentTime;
    seekGlobally(video, target);
    if (step) showSeekFeedback("subtitle", step);
    else if (before - video.currentTime > 0.1) showSeekFeedback("restart", -1);
}

export function seekBySubtitle(offset: number) {
    if (!state.subtitles.length) return;

    clearSearchMatches();

    const delay = state.globalSubDelay;
    const { index: currentIdx, step } = subtitleStep(state.subtitles, video.currentTime - delay, offset);
    if (currentIdx === -1) return;

    const targetSub = state.subtitles[currentIdx];

    video.pause();
    seekSubtitleTarget(targetSub.start + delay + 0.05, step);

    renderSubtitleOverlay({
        overlay,
        text: targetSub.text,
        highlighter: ankiSubtitleHighlighter
    });

    syncSubtitleStyle(currentIdx);
}

export function syncSubtitleStyle(idx: number) {
    state.lastClickedSubtitleIdx = idx;

    renderSubtitles();

    state.subtitleElements[idx]?.div.scrollIntoView({ behavior: "smooth", block: "center" });
}

export function restoreSubtitleFromCurrentTime() {
    const idx = findSubtitleIndexForPlaybackTime(state.subtitles, video.currentTime, state.globalSubDelay);

    if (idx === -1) return;

    syncSubtitleStyle(idx);
}
