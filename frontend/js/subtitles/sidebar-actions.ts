import { getPrimarySubtitleIndex } from "./timing.js";

import { overlay,sidebar,toggleBtn,video } from "../core/dom.js";

import { state } from "../core/state.js";

import { subtitleStep, findSubtitleIndexForOffset, findSubtitleIndexForPlaybackTime } from "./navigation.js";

import { seekSubtitleTarget, syncSubtitleStyle } from "./subtitles-sidebar.js";

import { clearSearchMatches } from "./search-controller.js";

import { renderSubtitleOverlay } from "./subtitles.js";

import { ankiSubtitleHighlighter } from "../highlighter/anki-highlighter.js";

import { playMedia, seekGlobally } from "../video/media-playback.js";

import { updateSubtitleSearchPanelLabels } from "./search-panel.js";

import { updateSubtitleSidebarLabels } from "./sidebar-shell.js";

export function getCurrentSubtitleIndexForNavigation(): number {
    const primaryIndex = getPrimarySubtitleIndex();
    if (primaryIndex !== -1) return primaryIndex;
    const currentTime = video.currentTime;
    const delay = state.globalSubDelay;
    const next = findSubtitleIndexForPlaybackTime(state.subtitles, currentTime, delay);
    // When playback is past the final cue, context/replay still use the last line.
    return next >= 0 ? next : findSubtitleIndexForOffset(state.subtitles, currentTime - delay, 1);
}

function goToAdjacentSubtitle(offset: number): void {
    const delay = state.globalSubDelay;
    const { index, step } = subtitleStep(state.subtitles, video.currentTime - delay, offset, "skip-active");
    if (index < 0) return;
    seekSubtitleTarget(state.subtitles[index].start + delay + 0.01, step);
    syncSubtitleStyle(index);
}

export function goToPreviousSubtitle(): void {
    goToAdjacentSubtitle(-1);
}

export function goToNextSubtitle(): void {
    goToAdjacentSubtitle(1);
}

export function replayCurrentSubtitle(): void {
    if (!state.subtitles.length) return;

    clearSearchMatches();

    const currentIndex = getPrimarySubtitleIndex() !== -1
        ? getPrimarySubtitleIndex()
        : getCurrentSubtitleIndexForNavigation();
    const targetSub = state.subtitles[currentIndex];

    if (!targetSub) return;

    seekGlobally(video, Math.max(0, targetSub.start + state.globalSubDelay + 0.01));

    renderSubtitleOverlay({
        overlay,
        text: targetSub.text,
        highlighter: ankiSubtitleHighlighter
    });

    syncSubtitleStyle(currentIndex);
    void playMedia(video);
}

export function focusSubtitleWordSearch(): void {
    if (sidebar?.classList.contains("hidden")) {
        toggleBtn?.click();
    }

    requestAnimationFrame(() => {
        const wordInput = document.getElementById("subtitleWordSearchInput") as HTMLInputElement | null;

        wordInput?.focus();
        wordInput?.select();
    });
}

export function updateSubtitleSearchPanelLanguage(): void {
    updateSubtitleSearchPanelLabels();
    updateSubtitleSidebarLabels();
}
