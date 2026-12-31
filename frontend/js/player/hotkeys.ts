import { shortcutCommand } from "../core/shortcuts.js";

export function isEditableHotkeyTarget(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;

    const tagName = target.tagName.toLowerCase();
    return (
        tagName === "input" ||
        tagName === "textarea" ||
        tagName === "select" ||
        target.isContentEditable
    );
}

export function shouldHandlePlayerHotkey(event: KeyboardEvent): boolean {
    if (document.querySelector("#settingsModal:not(.hidden)")) return false;
    if (event.code === "Space" && event.target instanceof HTMLElement && ["BUTTON", "SUMMARY"].includes(event.target.tagName)) return false;
    return !event.defaultPrevented && !isEditableHotkeyTarget(event.target);
}

export interface PlayerHotkeyActions {
    seekBySeconds: (seconds: number) => void;
    adjustVolume: (direction: number) => void;
    seekBySubtitle: (direction: number) => void;
    toggleFullscreen: () => void;
    stepFrame: (direction: number) => void;
    togglePlayback: () => void;
    replaySubtitle: () => void;
    focusSearch: () => void;
    toggleSubtitles: () => void;
}

export function bindPlayerHotkeys(actions: PlayerHotkeyActions): void {
    const handlers = {
        keyVolumeUp: () => actions.adjustVolume(1),
        keyVolumeDown: () => actions.adjustVolume(-1),
        keyPrevious: () => actions.seekBySubtitle(-1),
        keyNext: () => actions.seekBySubtitle(1),
        keyBackward: () => actions.seekBySeconds(-5),
        keyForward: () => actions.seekBySeconds(5),
        fullscreen: actions.toggleFullscreen,
        keyPreviousFrame: () => actions.stepFrame(-1),
        keyNextFrame: () => actions.stepFrame(1),
        keyPlay: actions.togglePlayback,
        keyAsk: () => document.getElementById("ask")?.click(),
        keyReplay: actions.replaySubtitle,
        keySearch: actions.focusSearch,
        keySubtitles: actions.toggleSubtitles,
    };
    document.addEventListener("keydown", (event) => {
        if (!shouldHandlePlayerHotkey(event)) return;
        const command = shortcutCommand(event);
        if (!command || command === "saveCandidate") return;
        event.preventDefault();
        handlers[command]();
    });
}
