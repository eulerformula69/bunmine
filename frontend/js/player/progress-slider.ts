import { playMedia, seekGlobally } from "../video/media-playback.js";
export function bindProgressSlider(video: HTMLVideoElement, progress: HTMLInputElement): void {
    let frame = 0;

    let drag: { id: number; source: string; playing: boolean } | undefined;
    const hint = document.getElementById("seekHint");
    const format = (t: number) => {
        const rounded = Math.round(t * 10) / 10;
        return Math.floor(rounded / 60) + ":" + (rounded % 60).toFixed(1).padStart(4, "0");
    };
    function paint(time: number, preview = false) {
        progress.style.setProperty("--played", (100 * time / (video.duration || 1)) + "%");
        progress.setAttribute("aria-valuetext", format(time));
        if (hint && preview) {
            hint.hidden = false;
            hint.textContent = format(time);
        }
    }
    function update() {
        if (drag) return;
        progress.max = String(Number.isFinite(video.duration) ? video.duration : 0);
        progress.value = String(video.currentTime);
        paint(video.currentTime);
    }
    const animate = () => {
        frame = 0;
        update();
        if (!video.paused && !video.ended) frame = requestAnimationFrame(animate);
    };
    const start = () => {
        if (!frame) animate();
    };
    const stop = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        update();
    };

    function commit(target: number) {
        if (!Number.isFinite(video.duration) || !video.duration) return;
        seekGlobally(video, target);
        update();
    }
    function finish(apply: boolean, resume = true) {
        const saved = drag;
        drag = undefined;
        delete video.dataset.scrubbing;
        if (hint) hint.hidden = true;
        if (saved && saved.source === video.src) {
            if (apply) commit(Number(progress.value));
            if (resume && saved.playing) void playMedia(video);
        }
        update();
    }
    progress.onpointerdown = e => {
        if (drag || e.button !== 0 || !video.duration) return;
        drag = { id: e.pointerId, source: video.src, playing: !video.paused };
        video.dispatchEvent(new Event("scrub-start"));
        video.dataset.scrubbing = "true";
        progress.setPointerCapture?.(e.pointerId);
        video.pause();
    };
    progress.oninput = () => paint(Number(progress.value), true);
    progress.onchange = () => {
        if (!drag && Math.abs(Number(progress.value) - video.currentTime) > 0.0005) {
            commit(Number(progress.value));
            if (hint) hint.hidden = true;
        }
    };
    progress.onpointerup = e => {
        if (drag?.id === e.pointerId) finish(true);
    };
    progress.onpointercancel = progress.onlostpointercapture = e => {
        if (drag?.id === e.pointerId) finish(false);
    };
    progress.onpointermove = e => {
        if (drag || !hint || !video.duration) return;
        const rect = progress.getBoundingClientRect();
        hint.hidden = false;
        hint.textContent = format(video.duration * Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)));
    };
    progress.onpointerleave = () => { if (!drag && hint) hint.hidden = true; };
    progress.onkeydown = e => {
        if (e.key === "Escape") finish(false);
        if (drag) return;
        if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        commit(video.currentTime + (/Right|Up/.test(e.key) ? 1 : -1) * (e.shiftKey ? 5 : 1));
    };
    window.addEventListener("blur", () => finish(false));
    for (const event of ["emptied", "loadstart"]) {
        video.addEventListener(event, () => finish(false, false));
    }
    let loading: ReturnType<typeof setTimeout>;
    video.addEventListener("seeking", () => {
        clearTimeout(loading);
        loading = setTimeout(() => {
            if (video.seeking && hint && !drag) {
                hint.hidden = false;
                hint.textContent = "…";
            }
        }, 300);
    });
    video.addEventListener("seeked", () => { if (!drag && hint) hint.hidden = true; });
    video.addEventListener("play", start);
    for (const event of ["pause", "ended", "emptied"]) video.addEventListener(event, stop);
    for (const event of ["timeupdate", "loadedmetadata", "seeking", "seeked"]) {
        video.addEventListener(event, update);
    }
    start();
}
