import { shortcutWheelCommand } from "../core/shortcuts.js";

export function adjustPlaybackVolume(video: HTMLVideoElement, slider: HTMLInputElement, direction: number): void {
    const next = Math.max(0, Math.min(1, Math.round((video.volume + direction * 0.05) * 100) / 100));
    video.volume = next;
    slider.value = String(next);
    slider.dispatchEvent(new Event("input", { bubbles: true }));
    slider.dispatchEvent(new Event("change", { bubbles: true }));
}

export function bindVolumeWheel(container: HTMLElement, video: HTMLVideoElement, slider: HTMLInputElement): void {
    container.addEventListener("wheel", event => {
        if (event.defaultPrevented || (event.target instanceof Element && event.target.closest(".comprehension-details, #fragment"))) return;
        const command = shortcutWheelCommand(event);
        if (!command) return;
        event.preventDefault();
        adjustPlaybackVolume(video, slider, command === "keyVolumeUp" ? 1 : -1);
    }, { passive: false });
}
