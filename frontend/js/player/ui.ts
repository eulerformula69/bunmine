import { showSeekFeedback } from "./seek-feedback.js";
import { seekGlobally } from "../video/media-playback.js";
import { setControlIcon } from "./control-icons.js";
import { logger } from "../core/logger.js";
import { showToast } from "../core/notifications.js";
import { t } from "../core/translate.js";


import { i18n } from "../core/i18n.js";

import { state } from "../core/state.js";

import { addCardToDeck,addKnownBasicBtn,fullscreenBtn,playPause,settingsBtn,video } from "../core/dom.js";

export { showToast, showActionToast } from "../core/notifications.js";

export function updatePlayButton(): void {
    setControlIcon(playPause, video.paused ? "play" : "pause");
    const label = i18n[state.currentLang].dict[video.paused ? "play" : "pause"];
    playPause.setAttribute("aria-label", label);
    playPause.title = label;
}

export function updateFullscreenButtonText(): void {
    if (!fullscreenBtn) return;

    const isFullscreen = !!document.fullscreenElement;
    const key = isFullscreen ? "exitFullscreen" : "fullscreen";
    const label = i18n[state.currentLang].dict[key] || (isFullscreen ? "Exit Fullscreen" : "Fullscreen");

    setControlIcon(fullscreenBtn, "fullscreen");
    fullscreenBtn.title = label;
    fullscreenBtn.setAttribute("aria-label", label);
}

export function updateIconButtons(): void {
    if (settingsBtn) {
        const settingsLabel = i18n[state.currentLang].dict.settings || "Settings";
        setControlIcon(settingsBtn, "settings");
        settingsBtn.title = settingsLabel;
        settingsBtn.setAttribute("aria-label", settingsLabel);
    }

    updatePlayButton();
    updateFullscreenButtonText();
}

export async function toggleFullscreenMode(): Promise<void> {
    try {
        if (!document.fullscreenElement) {
            await document.documentElement.requestFullscreen();
            if (window.matchMedia?.("(pointer: coarse) and (orientation: portrait)")?.matches) {
                // Some mobile browsers only permit orientation locking after entering fullscreen.
                const orientation = window.screen.orientation as ScreenOrientation & {
                    lock?(mode: "landscape"): Promise<void>;
                };
                try {
                    await orientation?.lock?.("landscape");
                } catch {
                    // Keep native fullscreen available when the browser requires a physical turn.
                }
            }
        } else {
            await document.exitFullscreen();
        }
    } catch (err) {
        logger.error("Fullscreen toggle failed:", err);
        showToast(t("fullscreenFailed"), "error");
    }
}

export function isTypingTarget(target: EventTarget | null): boolean {
    if (!target || !(target instanceof HTMLElement)) return false;

    const tag = target.tagName;
    return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

// add dynamic frame step
export const FRAME_STEP_SECONDS = 1 / 24;

export function stepFrame(direction: number): void {
    if (!video.duration || Number.isNaN(video.duration)) return;

    video.pause();

    const nextTime = Math.max(
        0,
        Math.min(video.duration, video.currentTime + (FRAME_STEP_SECONDS * direction))
    );

    seekGlobally(video, nextTime);

}

export function seekBySeconds(seconds: number): void {
    if (!video.duration || Number.isNaN(video.duration)) return;

    const nextTime = Math.max(
        0,
        Math.min(video.duration, video.currentTime + seconds)
    );

    const delta = nextTime - video.currentTime;
    seekGlobally(video, nextTime);
    if (delta) showSeekFeedback("seconds", delta);
}

export function getCleanSelectedText(): string {
    const selection = window.getSelection();

    if (!selection || selection.rangeCount === 0) {
        return "";
    }

    return selection
        .toString()
        .trim()
        .replace(/\s+/g, " ");
}

export function showAddKnownBasicButtonForSelection(): void {
    if (!addKnownBasicBtn && !addCardToDeck) return;

    const word = getCleanSelectedText();

    if (!word) {
        hideAddKnownBasicButton();
        return;
    }

    const selection = window.getSelection();

    if (!selection || selection.rangeCount === 0) {
        hideAddKnownBasicButton();
        return;
    }

    const range = selection.getRangeAt(0);
    const rect = range.getBoundingClientRect();

    if (!rect || rect.width === 0 || rect.height === 0) {
        hideAddKnownBasicButton();
        return;
    }

    state.selectedKnownBasicWord = word;

    addKnownBasicBtn?.classList.remove("hidden");
    addCardToDeck?.classList.remove("hidden");
    const panel = document.getElementById("selectionActions");
    if (panel) {
        panel.classList.remove("hidden");
        const bounds = document.getElementById("main")!.getBoundingClientRect();
        const width = panel.offsetWidth;
        const height = panel.offsetHeight;
        const left = Math.max(4, Math.min(rect.left + rect.width / 2 - bounds.left - width / 2, bounds.width - width - 4));
        panel.style.left = `${left}px`;
        panel.style.top = `${Math.max(4, Math.min(rect.bottom - bounds.top + 8, bounds.height - height - 4))}px`;
    }
}

export function hideAddKnownBasicButton(): void {
    document.getElementById("selectionActions")?.classList.add("hidden");
    addKnownBasicBtn?.classList.add("hidden");
    addCardToDeck?.classList.add("hidden");
    state.selectedKnownBasicWord = "";
}
