import { bindSettingsModal } from "../core/settings-modal.js";
import { showPlaybackFeedback } from "./seek-feedback.js";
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

function bindExtraActions(touch?: MediaQueryList) {
    const trigger = document.getElementById("moreActions");
    const panel = document.getElementById("extraActions");
    if (!trigger || !panel || !("showPopover" in panel)) return () => false;

    const sync = () => {
        trigger.hidden = !!touch?.matches;
        panel.popover = trigger.hidden ? null : "auto";
    };
    sync();
    touch?.addEventListener?.("change", sync);
    panel.addEventListener("beforetoggle", event => {
        if ((event as ToggleEvent).newState !== "open") return;
        const rect = trigger.getBoundingClientRect();
        panel.style.bottom = window.innerHeight - rect.top + 6 + "px";
        panel.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 232)) + "px";
    });
    const close = () => {
        if (panel.popover && panel.matches(":popover-open")) panel.hidePopover();
    };
    panel.addEventListener("click", close, true);
    window.addEventListener("resize", close);
    return () => panel.matches(":popover-open");
}

export function togglePlayback(video: HTMLVideoElement): void {
    if (video.paused) {
        void playMedia(video);
        if (!video.paused) showPlaybackFeedback("play");
    } else {
        video.pause();
        showPlaybackFeedback("pause");
    }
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
        togglePlayback(video);
    };
    videoContainer.addEventListener("click", (event) => {
        const target = event.target;
        if (target instanceof Element && target.closest("#controls, #episodeNavigation, .subtitle-overlay-line, dialog")) return;
        togglePlayback(video);
    });

    bindSettingsModal();

    bindProgressSlider(video, progress);
    const touch = window.matchMedia?.("(pointer: coarse) and (max-width: 1200px)");
    const actionsOpen = bindExtraActions(touch);
    let touchTimer: ReturnType<typeof setTimeout> | undefined;
    const setControlsVisible = (visible: boolean) => {
        const keyboard = controls.matches(":has(:focus-visible)") || document.activeElement === progress;
        visible ||= actionsOpen();
        visible ||= video.paused || (keyboard && !touch?.matches) || !!video.dataset.scrubbing || !!document.querySelector("#fragment:not([hidden])");
        videoContainer.classList.toggle("controls-hidden", !visible);
        controls.style.opacity = visible ? "1" : "0";
        controls.style.pointerEvents = visible ? "auto" : "none";
    };
    const scheduleTouchHide = () => {
        clearTimeout(touchTimer);
        if (touch?.matches && !video.paused) {
            touchTimer = setTimeout(() => setControlsVisible(false), 2400);
        }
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
        if (touch?.matches) return;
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
        scheduleTouchHide();
        if (pointerOverVideo) setControlsVisible(false);
    });
    video.addEventListener("pause", () => { showCursor(); setControlsVisible(true); });
    videoContainer.addEventListener("touchstart", () => {
        clearTimeout(touchTimer);
        setControlsVisible(true);
    }, { passive: true });
    videoContainer.addEventListener("touchend", scheduleTouchHide);
    videoContainer.addEventListener("touchcancel", scheduleTouchHide);
    video.addEventListener("ended", showCursor);

    controls.addEventListener("focusin", () => {
        setControlsVisible(true);
    });

    options.videoPickerCancelButton?.addEventListener("click", () => {
        options.videoPickerModal?.classList.add("hidden");
        dropzone.classList.remove("hidden");
    });
}
