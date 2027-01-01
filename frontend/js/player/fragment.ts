import { showToast } from "../core/notifications.js";
import { likelyPrewarmed } from "./fragment-prewarm.js";
import { requestId } from "../core/request-id.js";
import { attachFragmentCard } from "./fragment-card.js";
import { t } from "../core/translate.js";
import { fetchFragment, FragmentResult, listeningAudio } from "./fragment-api.js";
import { AnkiMediaController } from "./anki-actions.js";
import { candidateApi } from "./candidate-api.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";
import { createCandidateLoop } from "./candidate-loop.js";
import { setStudyAnchor, saveLibraryWatchProgress } from "../video/progress.js";
import { playMedia } from "../video/media-playback.js";
import { fragmentMemory, matches, sameClip, SavedFragment } from "./fragment-memory.js";
import { createFragmentRange } from "./fragment-range.js";
import { renderMachineDraft } from "./fragment-draft.js";

export function bindFragment(video: HTMLVideoElement, loop: ReturnType<typeof createCandidateLoop>,
    options: { controller: AnkiMediaController; leaveReview(): void; refresh(): Promise<void> }) {
    const panel = document.getElementById("fragment")!;
    const timeline = createFragmentRange(panel, video, changed);
    const bounds = timeline.bounds;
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
    const mine = button("mineFragment");
    let mining: AbortController | undefined;
    let bound: { key: string; noteId: number; clip: FragmentResult; text: string } | undefined;
    const manual = button("updateLastCardBtn");
    let manualDisabled = false;
    const tracks = document.getElementById("fragmentTrack") as HTMLSelectElement;
    const info = document.getElementById("fragmentSource")!;
    let trackIndex: string | undefined;
    let sceneVersion: string | undefined;
    let typed = false;
    let generated = "";
    let corrected = false;
    let firstEdit = true;
    let verified: FragmentResult | undefined;
    const memory = fragmentMemory();
    const useRecognition = button("useRecognition");
    const undo = button("undoDraft");
    const remove = button("deleteDraft");

    function showRecovery() {
        const last = memory.last();
        const edit = memory.draft();
        button("restoreFragment").hidden = !!session || !last || !!(edit && sameClip(last,edit));
        button("restoreDraft").hidden = !!session || !edit;
        remove.hidden = !session || !edit;
        undo.hidden = !session || !memory.previous();
    }
    function rememberEdit() {
        if (!typed || !verified || !session || source !== JSON.stringify(getCurrentVideoPayload())) return;
        const {audioStart:start, audioEnd:end} = bounds();
        memory.remember({...verified,start,end}, draft.textContent || "", corrected ? "edited" : "manual", firstEdit);
        firstEdit = false;
        showRecovery();
    }
    function applyMachine(data: FragmentResult) {
        generated = data.text;
        renderMachineDraft(draft, generated, data.breakOffsets);
        typed = corrected = false;
        firstEdit = true;
        useRecognition.hidden = true;
        info.title = t("fragDraft", { model: data.model, track: data.trackIndex });
        announce("ready", t("fragReady"));
        updateSave();
    }
    useRecognition.onclick = () => {
        if (result?.text) applyMachine(result);
    };
    let restoring = false;
    let requestMode: "asr" | "audio" | "manual" = "asr";

    const details = panel.querySelector("details")!;
    const dismiss = button("closeFragment");
    const scene = document.getElementById("saveScene");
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
        const word = selectionWord();
        const selectable = !!(session && result && word);
        const sameBound = bound && bound.clip === result && bound.text === draft.textContent?.trim();
        save.hidden = !selectable || !!mining;
        save.disabled = save.hidden || !!pending || saving;
        mine.hidden = !mining && !(session && result && draft.textContent?.trim());
        mine.disabled = !mining && (mine.hidden || !!pending || saving);
        const action = mining ? "cancel" : sameBound ? "fragCardRetry" : "updateLastCard";
        mine.textContent = t(action);
        mine.title = t(action === "updateLastCard" ? "fragMineHint" : action);
    }

    function showTracks(data: FragmentResult) {
        tracks.replaceChildren();
        info.textContent = "";
        const choices = data.tracks || [];
        tracks.hidden = !data.chooseTrack && choices.length < 2;
        if (data.chooseTrack) tracks.append(new Option(t("fragChoose"), ""));
        for (const track of choices) {
            const language = ["ja", "jpn"].includes(track.language) ? t("fragLanguage")
                : track.language === "und" ? t("fragUnknown") : track.language;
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
        timeline.bind();
        if (trackIndex && trackIndex !== tracks.value) {
            verified = undefined;
            typed = corrected = false;
            firstEdit = true;
            draft.textContent = "";
        }
        trackIndex = tracks.value;
        changed();
        void request(requestMode === "asr", requestMode === "audio");
    };

    function cancel() {
        draft.classList.remove("asr-paused");
        useRecognition.hidden = true;
        listening?.abort();
        pending?.abort();
        pending = undefined;
        result = undefined;
        mining?.abort();
        mining = undefined;
        updateSave();
    }

    async function request(recognize: boolean, play = !recognize, restore?: SavedFragment) {
        if (!session) return;
        const saved = session;
        mining?.abort();
        mining = undefined;
        const { audioStart, audioEnd } = bounds();
        pending?.abort();
        const job = pending = new AbortController();
        restoring = !!restore;
        requestMode = recognize ? "asr" : play ? "audio" : "manual";
        useRecognition.hidden = true;
        if (recognize) {
            draft.classList.remove("asr-paused");
            listening?.abort();
            info.title = "";
            result = undefined;
            if (!typed) draft.textContent = "";
            generated = "";
        }
        announce("busy", recognize ? t(Date.now() < warmedUntil || likelyPrewarmed() ? "fragBusy" : "fragCold") : t("fragLoading"));
        updateSave();
        try {
            const data = await fetchFragment(audioStart, audioEnd, recognize, job.signal, trackIndex, video);
            if (job.signal.aborted || session !== saved || saved.src !== video.src) return;
            if (sceneVersion && sceneVersion !== data.sourceVersion) throw new Error(t("fragStale"));
            if (restore && !matches(restore, data)) {
                if (restore.origin === "asr") memory.discardMachine();
                throw new Error(t("fragStale"));
            }
            if (verified && verified.sourceVersion !== data.sourceVersion) throw new Error(t("fragStale"));
            showTracks(data);
            if (data.chooseTrack) {
                announce("choose", t("fragChoose"));
                return;
            }
            if (recognize && data.model) warmedUntil = Date.now() + 300_000;
            if (restore) {
                data.model = restore.model;
                if (restore.origin === "asr") {
                    data.text = restore.text;
                    data.breakOffsets = undefined;
                } else {
                    draft.textContent = restore.text;
                    typed = true;
                    corrected = restore.origin === "edited";
                    firstEdit = false;
                }
            }
            if (corrected && verified && !data.model) data.model = verified.model;
            verified = result = data;
            timeline.bind(data);
            trackIndex = data.trackIndex;
            if ((recognize || restore?.origin === "asr") && data.text) {
                memory.remember(data,data.text,"asr",false);
                if (typed) {
                    useRecognition.hidden = false;
                    announce("manual", t("fragProtected"));
                } else applyMachine(data);
            } else {
                if (typed) {
                    if (!restore) rememberEdit();
                    announce("manual", t("fragManual"));
                }
                else if (recognize) announce("empty", t("fragSilent"));
                else announce("audio", t("fragTrack", { track: data.trackIndex }));
                if (play) await playClip(data);
            }
            showRecovery();
        } catch (error) {
            if (!job.signal.aborted) announce("error", (error as Error).message);
        } finally {
            if (pending === job) {
                pending = undefined;
                updateSave();
            }
        }
    }

    let listening: AbortController | undefined;
    async function playClip(data: FragmentResult) {
        listening?.abort();
        const job = listening = new AbortController();
        try {
            const audio = await listeningAudio(data, job.signal);
            if (job.signal.aborted || data !== result || !session || video.src !== session.src) return;
            loop.set({ ...bounds(), audio }, true);
            void playMedia(video);
        } catch (error) {
            if (!job.signal.aborted) announce("error", (error as Error).message);
        }
    }
    video.addEventListener("fragment-audio-error", () => {
        if (session) announce("error", t("fragAudioFailed"));
    });

    function fragmentSnapshot(target: "candidate" | "lastCard") {
        const validateAnki = target === "lastCard";
        if (!session || !result || saving || pending || mining) return;
        if (source !== JSON.stringify(getCurrentVideoPayload()) || video.src !== session.src) {
            close(false);
            return;
        }
        const word = validateAnki ? "" : selectionWord();
        const text = draft.textContent?.trim() || "";
        if (!text || (!validateAnki && (!word || !text.includes(word)))) {
            announce("ready", t("fragSelect"));
            return;
        }
        return options.controller.buildSnapshot({validateAnki, fragment: {
            ...bounds(), trackIndex: result.trackIndex, sourceVersion: result.sourceVersion, text, word,
            origin: corrected ? "edited" : generated ? "asr" : "manual",
            model: generated || corrected ? result.model : undefined
        }});
    }

    mine.onmousedown = e => e.preventDefault();
    mine.onclick = async () => {
        if (mining) {
            mining.abort();
            mining = undefined;
            announce("ready", t("fragReady"));
            updateSave();
            return;
        }
        let job: AbortController | undefined;
        let progress: HTMLElement | undefined;
        try {
            const snapshot = fragmentSnapshot("lastCard");
            if (!snapshot) return;
            const clip = result!;
            const text = snapshot.combinedText;
            const key = JSON.stringify([snapshot.videoPayload, snapshot.sourceVersion, snapshot.trackIndex,
                snapshot.audioStart, snapshot.audioEnd, text, snapshot.ankiUrl, snapshot.deckName]);
            job = mining = new AbortController();
            updateSave();
            progress = showToast(t("manualCardUpdating"), "info", 0);
            job.signal.addEventListener("abort", () => progress?.remove(), { once: true });
            announce("anki", t("fragCardConnecting"));
            await attachFragmentCard(snapshot, options.controller, {
                signal: job.signal, retryNoteId: bound?.key === key ? bound.noteId : undefined,
                attaching: noteId => {
                    if (mining !== job) return;
                    bound = { key, noteId, clip, text };
                    announce("anki", t("candidateAttaching"));
                }
            });
            showToast(t("manualCardUpdated"), "success", 5000);
            if (mining === job) {
                bound = undefined;
                announce("saved", t("candidateDone"));
            }
        } catch (error) {
            if (job?.signal.aborted) return;
            const message = error instanceof Error ? error.message : String(error);
            showToast(message, "error", 6000);
            if (mining === job) announce("error", message);
        } finally {
            progress?.remove();
            if (mining === job) mining = undefined;
            updateSave();
        }
    };
    save.onmousedown = e => e.preventDefault();
    save.onclick = async () => {
        const current = result;
        const text = draft.textContent?.trim();
        try {
            const snapshot = fragmentSnapshot("candidate");
            if (!snapshot) return;
            saving = true;
            updateSave();
            const key = JSON.stringify(snapshot);
            if (capture?.key !== key) capture = { key, id: requestId() };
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
            updateSave();
        }
    };

    function changed() {
        video.pause();
        loop.set(null);
        cancel();
        if (!typed) draft.textContent = "";
        info.title = "";
        generated = "";
        rememberEdit();
        announce("changed", t(typed ? "fragVerify" : "fragChanged"));
        button("saveFragment").disabled = true;
    }
    function open() {
        if (session || !Number.isFinite(video.duration) || video.duration < 0.25) return;
        replaceAllowed = false;
        initiator = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const range = loop.getRange();
        options.leaveReview();
        session = { time: video.currentTime, playing: !video.paused, src: video.src };
        source = JSON.stringify(getCurrentVideoPayload());
        setStudyAnchor(session.time);
        void saveLibraryWatchProgress({ force: true });
        video.pause();
        if (!window.matchMedia?.("(pointer: coarse)")?.matches &&
            (window.innerWidth < 760 || window.innerHeight < 500) && button("toggleSubs")?.getAttribute("aria-expanded") === "true") {
            button("toggleSubs").click();
        }
        const end = Math.min(video.duration, Math.max(0.25, range?.end ?? session.time));
        const start = Math.max(0, end - 15, Math.min(end - 0.25, range?.start ?? end - 8));
        timeline.reset(start, end, session.time);
        verified = undefined;
        firstEdit = true;
        corrected = false;
        trackIndex = undefined;
        sceneVersion = undefined;
        tracks.hidden = true;
        info.textContent = "";
        typed = false;
        capture = undefined;
        bound = undefined;
        draft.textContent = "";
        details.open = false;
        info.title = "";
        dismiss.title = t("fragClose") + " (Esc)";
        dismiss.setAttribute("aria-label", t("fragClose"));
        draft.setAttribute("aria-label", t("fragDraftLabel"));
        tracks.setAttribute("aria-label", t("fragAudio"));
        panel.hidden = false;
        if (scene) dismiss.before(scene);
        showRecovery();
        panel.focus({ preventScroll: true });
        manualDisabled = manual.disabled;
        manual.disabled = true;
        changed();
    }
    function close(restore = true, resume = true) {
        const saved = session;
        if (!saved) return;
        // The export owns its snapshot. Leaving the editor must not cancel the write.
        mining = undefined;
        cancel();
        timeline.bind();
        session = undefined;
        panel.hidden = true;
        if (scene) button("ask").after(scene);
        showRecovery();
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
    function recover(slot?: SavedFragment) {
        if (!slot) return;
        open();
        if (!session) return;
        cancel();
        loop.set(null);
        video.pause();
        verified = undefined;
        typed = corrected = false;
        draft.textContent = generated = "";
        timeline.reset(slot.startMs/1000,slot.endMs/1000,session.time);
        trackIndex = slot.trackIndex;
        void request(false,false,slot);
    }
    button("restoreDraft").onclick = () => recover(memory.draft());
    button("restoreFragment").onclick = () => recover(memory.last());
    undo.onclick = () => {
        memory.undo();
        showRecovery();
        recover(memory.draft());
    };
    remove.onclick = () => {
        const active = memory.draft();
        memory.clear();
        if (active && typed && verified && matches(active, {...verified,start:bounds().audioStart,end:bounds().audioEnd})) {
            typed = corrected = false;
            draft.textContent = generated = "";
            announce("manual", t("fragDeleted"));
            updateSave();
        }
        showRecovery();
    };
    video.addEventListener("loadedmetadata", showRecovery);
    video.addEventListener("emptied", () => {
        memory.discardMachine();
        showRecovery();
    });
    showRecovery();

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
    let replaceAllowed = false;
    draft.onbeforeinput = event => {
        if (memory.otherDraft() && !replaceAllowed) {
            replaceAllowed = window.confirm(t("fragReplace"));
            if (!replaceAllowed) event.preventDefault();
        }
        if (!event.defaultPrevented) draft.classList.remove("asr-paused");
    };
    draft.addEventListener("compositionstart", () => draft.classList.remove("asr-paused"));
    draft.oninput = () => {
        draft.classList.remove("asr-paused");
        mining?.abort();
        mining = undefined;
        typed = !!draft.textContent?.trim();
        if (generated) corrected = typed && draft.textContent !== generated;
        rememberEdit();
        if (pending && (requestMode === "asr" || restoring)) {
            pending.abort();
            pending = undefined;
        }
        if (typed && !result && !pending && (tracks.hidden || tracks.value)) void request(false, false);
        if (!result && !tracks.hidden && !tracks.value) {
            requestMode = "manual";
            announce("choose", t("fragChoose"));
            return;
        }
        if (!pending) announce("manual", t(typed ? "fragReady" : "fragManual"));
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
    function reviewScene(scene: Pick<SavedFragment, "sourceVersion" | "startMs" | "endMs" | "text"> & {trackIndex: string | null}) {
        close();
        open();
        if (!session) return;
        sceneVersion = scene.sourceVersion;
        trackIndex = scene.trackIndex ?? undefined;
        timeline.reset(scene.startMs / 1000, scene.endMs / 1000, scene.endMs / 1000);
        draft.textContent = scene.text;
        typed = !!scene.text;
        video.currentTime = scene.startMs / 1000;
        void request(false, false);
    }
    function sceneClip() {
        if (!session) return;
        return { ...bounds(), trackIndex, sourceVersion: verified?.sourceVersion ?? sceneVersion,
            text: draft.textContent?.trim() || "" };
    }
    return { replay, active: () => !!session, reviewScene, sceneClip };
}
