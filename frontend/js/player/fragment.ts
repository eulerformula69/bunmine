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
    const tracks = document.getElementById("fragmentTrack") as HTMLSelectElement;
    const info = document.getElementById("fragmentSource")!;
    let trackIndex: string | undefined;
    let typed = false;
    let generated = "";
    let requestMode: "asr" | "audio" | "manual" = "asr";

    const details = panel.querySelector("details")!;
    const dismiss = button("closeFragment");
    let initiator: HTMLElement | null = null;
    let warmedUntil = 0;
    function announce(state: string, message: string) {
        panel.dataset.state = state;
        status.textContent = message;
        draft.setAttribute("aria-busy", String(state === "busy"));
        button("recognize").disabled = state === "busy";
    }

    function selectionWord() {
        const selection = window.getSelection();
        if (!selection || !draft.contains(selection.anchorNode) || !draft.contains(selection.focusNode)) return "";
        return selection.toString().trim();
    }
    function updateSave() {
        save.hidden = !session || !result || !selectionWord();
        save.disabled = save.hidden || !!pending || saving;
    }

    function showTracks(data: FragmentResult) {
        tracks.replaceChildren();
        info.textContent = "";
        const choices = data.tracks || [];
        tracks.hidden = !data.chooseTrack && choices.length < 2;
        if (data.chooseTrack) tracks.append(new Option(t("fragChoose"), ""));
        for (const track of choices) {
            const language = t(track.language === "und" ? "fragUnknown" : "fragLanguage");
            const label = [t("fragTrack", { track: track.index }), language, track.title].filter(Boolean).join(" · ");
            tracks.append(new Option(label, track.index));
            if (tracks.hidden && track.index === data.trackIndex) info.textContent = label;
        }
        tracks.value = data.trackIndex || "";
        if (data.multipleStreams && !data.chooseTrack) {
            info.textContent = [info.textContent, t("fragCheck")].filter(Boolean).join(" · ");
        }
    }
    tracks.onchange = () => {
        if (!tracks.value) return;
        trackIndex = tracks.value;
        changed();
        void request(requestMode === "asr", requestMode === "audio");
    };

    function cancel() {
        pending?.abort();
        pending = undefined;
        result = undefined;
        save.hidden = save.disabled = true;
    }

    async function request(recognize: boolean, play = !recognize) {
        if (!session) return;
        const saved = session;
        const { audioStart, audioEnd } = bounds();
        pending?.abort();
        const job = pending = new AbortController();
        requestMode = recognize ? "asr" : play ? "audio" : "manual";
        if (recognize) {
            info.title = "";
            result = undefined;
            if (!typed) draft.textContent = "";
            generated = "";
        }
        announce("busy", recognize ? t(Date.now() < warmedUntil ? "fragBusy" : "fragCold") : t("fragLoading"));
        save.disabled = true;
        try {
            const data = await fetchFragment(audioStart, audioEnd, recognize, job.signal, trackIndex, video);
            if (job.signal.aborted || session !== saved || saved.src !== video.src) return;
            showTracks(data);
            if (data.chooseTrack) {
                announce("choose", t("fragChoose"));
                return;
            }
            if (recognize && data.model) warmedUntil = Date.now() + 300_000;
            result = data;
            trackIndex = data.trackIndex;
            if (recognize && data.text) {
                generated = data.text;
                draft.textContent = generated;
                typed = false;
                info.title = t("fragDraft", { model: data.model, track: data.trackIndex });
                announce("ready", t("fragReady"));
            } else {
                if (typed) announce("manual", t("fragManual"));
                else if (recognize) announce("empty", t("fragSilent"));
                else announce("audio", t("fragTrack", { track: data.trackIndex }));
                if (play) playClip(data);
            }
        } catch (error) {
            if (!job.signal.aborted) announce("error", (error as Error).message);
        } finally {
            if (pending === job) {
                pending = undefined;
                updateSave();
            }
        }
    }

    function playClip(data: FragmentResult) {
        loop.set({ ...bounds(), audio: data.audio }, true);
        void playMedia(video);
    }

    save.onmousedown = e => e.preventDefault();
    save.onclick = async () => {
        if (!session || !result || saving || pending) return;
        if (source !== JSON.stringify(getCurrentVideoPayload()) || video.src !== session.src) return close(false);
        const word = selectionWord();
        const text = draft.textContent?.trim() || "";
        if (!word || !text.includes(word)) {
            announce("ready", t("fragSelect"));
            return;
        }
        const current = result;
        saving = save.disabled = true;
        try {
            const snapshot = options.controller.buildSnapshot({ validateAnki: false, fragment: {
                ...bounds(), trackIndex: current.trackIndex, text, word,
                origin: generated ? (text === generated ? "asr" : "edited") : "manual",
                model: generated ? current.model : undefined
            } });
            const key = JSON.stringify(snapshot);
            if (capture?.key !== key) capture = { key, id: crypto.randomUUID() };
            await candidateApi.capture({ ...snapshot, captureId: capture.id });
            if (current === result && text === draft.textContent?.trim()) {
                announce("saved", t("candidateSaved"));
                if (document.activeElement === document.body) button("resume").focus();
            }
            await options.refresh().catch(error => console.warn("Candidate list refresh failed", error));
        } catch (error) {
            if (current === result) {
                announce("error", (error as Error).message);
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
        if (!typed) draft.textContent = "";
        info.title = "";
        generated = "";
        a.value = formatTime(left.value);
        b.value = formatTime(right.value);
        const duration = Number((+right.value - +left.value).toFixed(2));
        document.getElementById("fragmentTitle")!.textContent = t("fragTitle", { length: duration });
        for (const input of [left, right]) {
            const percent = 100 * (+input.value - +input.min) / (+input.max - +input.min);
            input.style.setProperty("--played", percent + "%");
            input.setAttribute("aria-valuetext", formatTime(input.value));
        }
        announce("changed", t(typed ? "fragVerify" : "fragChanged"));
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
        initiator = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const range = loop.getRange();
        session = { time: video.currentTime, playing: !video.paused, src: video.src };
        source = JSON.stringify(getCurrentVideoPayload());
        options.leaveReview();
        setStudyAnchor(session.time);
        void saveLibraryWatchProgress({ force: true });
        video.pause();
        if ((window.innerWidth < 760 || window.innerHeight < 500) && button("toggleSubs")?.getAttribute("aria-expanded") === "true") {
            button("toggleSubs").click();
        }
        const end = Math.min(video.duration, Math.max(0.25, range?.end ?? session.time));
        const start = Math.max(0, end - 15, Math.min(end - 0.25, range?.start ?? end - 8));
        for (const input of [left, right]) {
            input.min = String(Math.max(0, Math.floor(start - 6)));
            input.max = String(Math.min(video.duration, Math.ceil(end + 6)));
        }
        left.value = String(start);
        right.value = String(end);
        trackIndex = undefined;
        tracks.hidden = true;
        info.textContent = "";
        typed = false;
        capture = undefined;
        draft.textContent = "";
        details.open = false;
        info.title = "";
        dismiss.title = t("fragClose") + " (Esc)";
        dismiss.setAttribute("aria-label", t("fragClose"));
        draft.setAttribute("aria-label", t("fragDraftLabel"));
        tracks.setAttribute("aria-label", t("fragAudio"));
        panel.hidden = false;
        panel.focus({ preventScroll: true });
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
            if (resume) {
                const target = initiator && initiator !== document.body && !initiator.closest("[inert],[hidden]")
                    ? initiator : button("ask");
                target.focus({ preventScroll: true });
            }
        }
    }
    function replay() {
        open();
        if (!session) return;
        if (result) return playClip(result);
        return request(false);
    }
    dismiss.onclick = () => close();
    document.addEventListener("keydown", event => {
        if (!session || event.key !== "Escape" || event.isComposing || event.defaultPrevented) return;
        event.preventDefault();
        close();
    });
    button("listen").onclick = replay;
    button("resume").onclick = () => close();
    button("recognize").onclick = () => void request(true);
    button("ask").onclick = () => {
        if (session) return;
        open();
        void request(true);
    };
    document.addEventListener("selectionchange", updateSave);
    draft.oninput = () => {
        typed = !!draft.textContent?.trim();
        if (pending && requestMode === "asr") {
            pending.abort();
            pending = undefined;
        }
        if (typed && !result && !pending && (tracks.hidden || tracks.value)) void request(false, false);
        if (!result && !tracks.hidden && !tracks.value) {
            requestMode = "manual";
            announce("choose", t("fragChoose"));
            return;
        }
        if (!pending) announce("manual", t(generated ? "fragSelect" : "fragManual"));
        updateSave();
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
