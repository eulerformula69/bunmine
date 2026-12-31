import { bindSettingsModal } from "../core/settings-modal.js";
import { playMedia } from "../video/media-playback.js";
import { bindProgressSlider } from "./progress-slider.js";

export interface PlayerShellBindingsOptions {
    video: HTMLVideoElement;
    volume: HTMLInputElement;
    dropzone: HTMLElement;
    videoContainer: HTMLElement;
    multiInput: HTMLInputElement;
    playPause: HTMLElement;
    progress: HTMLInputElement;
    controls: HTMLElement;
    videoPickerModal?: HTMLElement | null;
    videoPickerCancelButton?: HTMLElement | null;
    handleFiles: (files: FileList | null) => unknown;
}

export function bindPlayerShell(options: PlayerShellBindingsOptions): void {
    const { video, volume, dropzone, videoContainer, multiInput, playPause,
        progress, controls } = options;

    video.volume = Number(volume.value);
    volume.addEventListener("input", () => {
        video.volume = Math.max(0, Math.min(1, parseFloat(volume.value) || 0));
    });

    for (const zone of [dropzone, videoContainer]) {
        zone.addEventListener("dragover", (event) => {
            event.preventDefault();
            zone.style.cursor = "pointer";
        });
        zone.addEventListener("drop", (event: DragEvent) => {
            event.preventDefault();
            options.handleFiles(event.dataTransfer?.files || null);
        });
    }

    const uploadButton = document.getElementById("clickToUpload");
    if (uploadButton) uploadButton.onclick = () => multiInput.click();
    multiInput.addEventListener("change", () => options.handleFiles(multiInput.files));

    playPause.onclick = (event) => {
        event.stopPropagation();
        if (video.paused) void playMedia(video); else video.pause();
    };
    videoContainer.addEventListener("click", (event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("#controls, #episodeNavigation, .subtitle-overlay-line")) return;
        if (video.paused) void playMedia(video); else video.pause();
    });

    bindSettingsModal();

    bindProgressSlider(video, progress);
    const setControlsVisible = (visible: boolean) => {
        visible ||= video.paused || controls.matches(":has(:focus-visible)") || document.activeElement === progress || !!video.dataset.scrubbing || !!document.querySelector("#fragment:not([hidden])");
        controls.style.opacity = visible ? "1" : "0";
        controls.style.pointerEvents = visible ? "auto" : "none";
    };
    const updateControlsHeight = () => {
        if (controls.offsetHeight) {
            const height = controls.offsetHeight + "px";
            videoContainer.style.setProperty("--player-controls-height", height);
            document.documentElement.style.setProperty("--dock-height", height);
        }
    };
    updateControlsHeight();
    new ResizeObserver(updateControlsHeight).observe(controls);
    setControlsVisible(true);
    let cursorTimer: ReturnType<typeof setTimeout> | undefined;
    let pointerOverVideo = false;
    const showCursor = () => {
        clearTimeout(cursorTimer);
        videoContainer.classList.remove("cursor-idle");
    };
    const scheduleCursorHide = () => {
        showCursor();
        if (!pointerOverVideo || video.paused || video.ended) return;
        cursorTimer = setTimeout(() => videoContainer.classList.add("cursor-idle"), 2000);
    };
    videoContainer.addEventListener("mousemove", (event) => {
        const target = event.target;
        pointerOverVideo = !(target instanceof Element && target.closest("#controls, #episodeNavigation, .subtitle-overlay-line"));
        scheduleCursorHide();
        const rect = videoContainer.getBoundingClientRect();
        const isBottom = event.clientY - rect.top >= rect.height - Math.max(120, controls.offsetHeight + 12);
        setControlsVisible(isBottom);
    });
    const leaveVideo = () => {
        pointerOverVideo = false;
        showCursor();
        setControlsVisible(false);
    };
    videoContainer.addEventListener("mouseleave", leaveVideo);
    document.documentElement.addEventListener("mouseleave", leaveVideo);
    window.addEventListener("blur", leaveVideo);
    videoContainer.addEventListener("mousedown", showCursor);
    video.addEventListener("play", () => {
        scheduleCursorHide();
        if (pointerOverVideo) setControlsVisible(false);
    });
    video.addEventListener("pause", () => { showCursor(); setControlsVisible(true); });
    videoContainer.addEventListener("touchstart", () => setControlsVisible(true));
    video.addEventListener("ended", showCursor);

    controls.addEventListener("focusin", () => {
        setControlsVisible(true);
    });

    document.addEventListener("visibilitychange", () => {
        if (document.hidden && !video.paused) void playMedia(video);
    });
    options.videoPickerCancelButton?.addEventListener("click", () => {
        options.videoPickerModal?.classList.add("hidden");
        dropzone.classList.remove("hidden");
    });
}
