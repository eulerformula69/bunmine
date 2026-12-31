import { t } from "../core/translate.js";
import { fetchFragment, FragmentResult } from "./fragment-api.js";
import { AnkiMediaController } from "./anki-actions.js";
import { candidateApi } from "./candidate-api.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";
import { createCandidateLoop } from "./candidate-loop.js";
import { setStudyAnchor, saveLibraryWatchProgress } from "../video/progress.js";
import { playMedia } from "../video/media-playback.js";
import { formatTime } from "../core/formatters.js";

export function bindFragment(video: HTMLVideoElement, loop: ReturnType<typeof createCandidateLoop>,
    options: { controller: AnkiMediaController; leaveReview(): void; refresh(): Promise<void> }) {
    const panel = document.getElementById("fragment")!;
    const [left, right] = Array.from(panel.querySelectorAll("input"));
    const [a, b] = Array.from(panel.querySelectorAll("output"));
    const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
    const draft = document.getElementById("draft")!;
    const status = panel.querySelector("small")!;
    let session: { time: number; playing: boolean; src: string } | undefined;

    let pending: AbortController | undefined;
    let result: FragmentResult | undefined;
    let source = "";
    let saving = false;
    let capture: { key: string; id: string } | undefined;
    const save = button("saveFragment");
    const manual = button("updateLastCardBtn");
    let manualDisabled = false;

    function cancel() {
        pending?.abort();
        pending = undefined;
        result = undefined;
        save.disabled = true;
    }

    async function request(recognize: boolean) {
        if (!session) return;
        const saved = session;
        const { audioStart, audioEnd } = bounds();
        pending?.abort();
        const job = pending = new AbortController();
        const previous = draft.textContent;
        if (recognize) result = undefined;
        status.textContent = recognize ? t("fragBusy") : t("fragLoading");
        save.disabled = true;
        try {
            const data = await fetchFragment(audioStart, audioEnd, recognize, job.signal);
            if (job.signal.aborted || session !== saved || saved.src !== video.src) return;
            if (recognize) {
                result = data;
                if (draft.textContent === previous && data.text) draft.textContent = data.text;
                status.textContent = data.text
                    ? t("fragDraft", { model: data.model, track: data.trackIndex })
                    : t("fragSilent");
                save.disabled = !data.text;
            } else {
                status.textContent = t("fragTrack", { track: data.trackIndex });
                save.disabled = !result?.text;
                playClip(data);
            }
        } catch (error) {
            if (!job.signal.aborted) status.textContent = (error as Error).message;
        } finally {
            if (pending === job) pending = undefined;
        }
    }

    function playClip(data: FragmentResult) {
        loop.set({ ...bounds(), audio: data.audio }, true);
        void playMedia(video);
    }

    save.onmousedown = e => e.preventDefault();
    save.onclick = async () => {
        if (!session || !result?.text || saving || pending) return;
        if (source !== JSON.stringify(getCurrentVideoPayload()) || video.src !== session.src) return close(false);
        const selection = window.getSelection();
        const word = selection?.toString().trim();
        const text = draft.textContent?.trim() || "";
        if (!selection || !word || !draft.contains(selection.anchorNode) || !draft.contains(selection.focusNode) || !text.includes(word)) {
            status.textContent = t("fragSelect");
            return;
        }
        const current = result;
        saving = save.disabled = true;
        try {
            const snapshot = options.controller.buildSnapshot({ validateAnki: false, fragment: {
                ...bounds(), trackIndex: current.trackIndex, model: current.model, text, word
            } });
            const key = JSON.stringify(snapshot);
            if (capture?.key !== key) capture = { key, id: crypto.randomUUID() };
            await candidateApi.capture({ ...snapshot, captureId: capture.id });
            if (current === result) status.textContent = t("candidateSaved");
            await options.refresh().catch(error => console.warn("Candidate list refresh failed", error));
        } catch (error) {
            if (current === result) {
                status.textContent = (error as Error).message;
                save.disabled = false;
            }
        } finally {
            saving = false;
        }
    };

    function bounds() {
        return { audioStart: Number(left.value), audioEnd: Number(right.value) };
    }
    function changed() {
        video.pause();
        loop.set(null);
        cancel();
        a.value = formatTime(left.value);
        b.value = formatTime(right.value);
        status.textContent = draft.textContent ? t("fragChanged") : "";
        button("saveFragment").disabled = true;
    }
    left.oninput = () => {
        left.value = String(Math.max(Number(right.value) - 15, Math.min(+left.value, +right.value - 0.25)));
        changed();
    };
    right.oninput = () => {
        right.value = String(Math.min(+left.value + 15, Math.max(+right.value, +left.value + 0.25)));
        changed();
    };
    function open() {
        if (session || !Number.isFinite(video.duration) || video.duration < 0.25) return;
        const range = loop.getRange();
        session = { time: video.currentTime, playing: !video.paused, src: video.src };
        source = JSON.stringify(getCurrentVideoPayload());
        options.leaveReview();
        setStudyAnchor(session.time);
        void saveLibraryWatchProgress({ force: true });
        video.pause();
        if (window.innerWidth < 760 && button("toggleSubs")?.getAttribute("aria-expanded") === "true") {
            button("toggleSubs").click();
        }
        const end = range?.end ?? Math.max(0.25, session.time);
        const start = range?.start ?? Math.max(0, end - 8);
        for (const input of [left, right]) {
            input.min = String(Math.max(0, Math.floor(start - 6)));
            input.max = String(Math.min(video.duration, Math.ceil(end + 6)));
        }
        left.value = String(start);
        right.value = String(end);
        capture = undefined;
        draft.textContent = "";
        panel.hidden = false;
        manualDisabled = manual.disabled;
        manual.disabled = true;
        changed();
    }
    function close(restore = true, resume = true) {
        const saved = session;
        if (!saved) return;
        cancel();
        session = undefined;
        panel.hidden = true;
        manual.disabled = manualDisabled;
        loop.set(null);
        setStudyAnchor();
        if (restore && video.src === saved.src) {
            video.pause();
            video.currentTime = saved.time;
            if (resume && saved.playing) void playMedia(video);
        }
    }
    function replay() {
        open();
        if (!session) return;
        if (result) return playClip(result);
        return request(false);
    }
    button("listen").onclick = replay;
    button("resume").onclick = () => close();
    button("recognize").onclick = () => void request(true);
    button("ask").onclick = () => {
        if (session) return;
        open();
        void request(true);
    };
    document.addEventListener("selectionchange", () => {
        if (session && result?.text && !pending && !saving && draft.contains(window.getSelection()?.anchorNode ?? null)) {
            save.disabled = false;
        }
    });
    draft.oninput = () => {
        if (pending) {
            pending.abort();
            pending = undefined;
            status.textContent = t("fragCancel");
        }
        save.disabled = !result?.text;
    };
    video.addEventListener("play", () => {
        if (session && !loop.getRange()) {
            video.pause();
            replay();
        }
    });
    video.addEventListener("candidate-selected", () => close(true, false));
    video.addEventListener("global-seek", () => close(false));
    video.addEventListener("emptied", () => close(false));
    video.addEventListener("loadstart", () => close(false));
    return { replay, active: () => !!session };
}
