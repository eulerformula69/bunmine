import { AnkiMediaSnapshot } from "../anki/media-snapshot.js";
import { reportError } from "./toast.js";

import { fetchNoteIdsByQuery,fetchNotesInfo } from "../anki/notes.js";

import { stripHtml } from "../anki/note-fields.js";

import { t } from "../core/translate.js";
import { getCleanSelectedText,showActionToast,showToast } from "./ui.js";

import { createCandidateExportService } from "./candidate-export.js";

import { candidateApi } from "./candidate-api.js";

import { createCandidateReviewController } from "./review-controller.js";

import { ankiMediaController,updateAnkiNoteWithSnapshot } from "./controllers.js";

import { sleep } from "../core/api.js";

import { createCandidateLoop } from "./candidate-loop.js";

import { sidebar,video } from "../core/dom.js";

import { createCandidatePanel } from "./candidate-panel.js";

import { ankiAcquireRunningState,runExclusiveAnkiAcquire } from "./anki-acquire-lock.js";

import { getCurrentVideoPayload } from "../video/media-payload.js";

import { playMedia } from "../video/media-playback.js";
import { fetchFragment, listeningAudio } from "./fragment-api.js";
import { setStudyAnchor } from "../video/progress.js";

import { playCandidateSource } from "./candidate-playback.js";

import { candidateContextSnapshot,captureCandidateContext,restoreCandidateContext } from "./candidate-context-model.js";

import { state } from "../core/state.js";

import { createCandidateCaptureController } from "./capture-controller.js";

import { getSubtitleContextRange } from "../subtitles/context-range.js";

import { getSubtitleIndexFromSelection } from "./selection-model.js";

export async function verifyCandidateAnkiNote(noteId: number, snapshot: AnkiMediaSnapshot): Promise<void> {
    const [note] = await fetchNotesInfo(snapshot.ankiUrl, [noteId]);
    const word = stripHtml(snapshot.selectedWord).toLowerCase();
    if (!note || !Object.values(note.fields || {}).some((field) =>
        stripHtml(field.value).toLowerCase().includes(word))) {
        throw new Error(t("candidateMismatch"));
    }
}

export const candidateExports = createCandidateExportService({
    source: candidateApi.source,
    configure: (snapshot) => {
        for (const key of ["ankiUrl", "deckName", "pictureField", "audioField", "wordAudioField", "sentenceField", "sentenceFuriganaField"] as const) {
            if (!snapshot[key]) snapshot[key] = (document.getElementById(key) as HTMLInputElement).value.trim();
            if (!snapshot[key] && (key === "ankiUrl" || key === "deckName")) throw new Error(t("candidateSettings"));
        }
    },
});

let candidateReviewToast: HTMLElement | null = null;

function clearCandidateReviewToast(): void {
    candidateReviewToast?.remove();
    candidateReviewToast = null;
}

function showCandidateReviewStatus(message: string): void {
    clearCandidateReviewToast();
    if (message === t("candidateDone")) {
        showToast(message, "success");
        return;
    }
    if (message === t("candidateSkipped")) {
        showToast(message);
        return;
    }
    if (message === t("candidateWaiting")) {
        candidateReviewToast = showActionToast(message, [{
            label: t("cancel"),
            onClick: () => {
                candidateReview.cancelAcquire();
                candidateReviewToast = null;
            }
        }], "info", 0);
        candidateReviewToast.classList.add("mp-toast-action-inline");
        return;
    }
    candidateReviewToast = showToast(message, "info", 0);
}

export const candidateReview = createCandidateReviewController({
    action: candidateApi.action,
    noteIds: (snapshot) => fetchNoteIdsByQuery(snapshot.ankiUrl, "", "AnkiConnect candidate baseline"),
    copy: (word) => navigator.clipboard.writeText(word),
    verify: verifyCandidateAnkiNote,
    update: (noteId, snapshot, check) => updateAnkiNoteWithSnapshot(noteId, snapshot, check),
    background: (candidate, completion) => {
        clearCandidateReviewToast();
        const word = candidate.snapshot.selectedWord || "";
        const pending = showToast(word + " · " + t("candidateAttaching"), "info", 0);
        void completion.then(() => {
            showToast(word + " · " + t("candidateDone"), "success");
        }, error => {
            reportError(new Error(word + " · " + (error instanceof Error ? error.message : String(error))));
        }).finally(() => pending.remove());
    },
    sleep,
    changed: () => candidatePanel.refresh(),
    status: showCandidateReviewStatus,
    now: () => Date.now(),
    removeAfterSuccess: () =>
        (document.getElementById("removeCandidateAfterAddEnabled") as HTMLInputElement | null)?.checked === true,
});

export const candidateLoop = createCandidateLoop(video);

let reviewAudio: AbortController | undefined;
let origin: { src: string; time: number; playing: boolean } | undefined;
function position() {
    return { src: video.src, time: video.currentTime, playing: !video.paused };
}
function stopReview(restore = true) {
    const saved = origin;
    origin = undefined;
    reviewAudio?.abort();
    reviewAudio = undefined;
    candidateLoop.set(null);
    if (restore && saved && saved.src === video.src) {
        video.pause();
        video.currentTime = saved.time;
        if (saved.playing) void playMedia(video);
    }
    setStudyAnchor();
}
video.addEventListener("fragment-audio-error", () => {
    if (reviewAudio) {
        stopReview();
        reportError(new Error(t("fragAudioFailed")));
    }
});
video.addEventListener("emptied", () => {
    if (reviewAudio) stopReview(false);
});
video.addEventListener("global-seek", () => {
    if (reviewAudio) stopReview(false);
    if (candidatePanel.isCandidateMode()) candidatePanel.leaveReview();
    candidatePanel.selectionCleared();
});

export const candidatePanel = createCandidatePanel({
    sidebar,
    exporting: candidateReview.exporting,
    busy: () => candidateReview.isBusy() || ankiAcquireRunningState.value,
    playback: (candidate, restart) => {
        if (document.querySelector("#fragment:not([hidden])")) return;
        if (candidate && JSON.stringify(candidate.snapshot.videoPayload) !== JSON.stringify(getCurrentVideoPayload())) candidate = undefined;
        if (candidate?.snapshot.kind === "asr-fragment") {
            if (!restart && reviewAudio) return;
            reviewAudio?.abort();
            const job = reviewAudio = new AbortController();
            const snapshot = candidate.snapshot;
            if (origin?.src !== video.src) origin = position();
            setStudyAnchor(origin.time);
            video.pause();
            candidateLoop.set(null);
            void fetchFragment(snapshot.audioStart, snapshot.audioEnd, false, job.signal, snapshot.trackIndex).then(async data => {
                if (job.signal.aborted) return;
                if (snapshot.trackIndex !== data.trackIndex) throw new Error("Аудиодорожка изменилась");
                const audio = await listeningAudio(data, job.signal);
                if (!job.signal.aborted) candidateLoop.set({ ...snapshot, audio }, true);
            }).catch(error => {
                if (!job.signal.aborted) {
                    stopReview();
                    reportError(error);
                }
            });
            return;
        }
        if (reviewAudio) stopReview();
        candidateLoop.set(candidate?.snapshot || null, restart);
    },
    select: async (candidate) => {
        video.dispatchEvent(new Event("candidate-selected"));
        const before = position();
        Object.assign(candidate, await playCandidateSource(candidate));
        if (candidate.snapshot.kind === "asr-fragment" && candidatePanel.isCandidateMode()) {
            origin = before.src === video.src ? before : position();
        }
        return restoreCandidateContext(candidate.snapshot, state.subtitles);
    },
    saveContext: (candidate, context, start, end) => candidateExports.trackSave(candidate.id,
        runExclusiveAnkiAcquire(() => candidateApi.context(candidate, context, start, end))),
    autoAcquireEnabled: () => !document.querySelector("#fragment:not([hidden])") &&
        (document.getElementById("autoAttachNextCardEnabled") as HTMLInputElement | null)?.checked === true,
    acquire: async (candidate, selectedWord) => {
        const saved = await candidateExports.load(candidate.id);
        saved.snapshot.selectedWord = selectedWord;
        await runExclusiveAnkiAcquire(() => candidateReview.acquireCandidate(saved));
    },
    attachManual: async (candidate) => {
        const saved = await candidateExports.load(candidate.id);
        await runExclusiveAnkiAcquire(() => candidateReview.attachLatestCandidate(saved));
    },
    reject: candidateReview.reject,
    error: (error) => {
        clearCandidateReviewToast();
        reportError(error);
    },
});

export const captureCandidate = createCandidateCaptureController({
    buildSnapshot: (index, recommendedRange) => {
        const snapshot = ankiMediaController.buildSnapshot({ subtitleIndex: index, validateAnki: false });
        const range = getSubtitleContextRange(index);
        snapshot.context = captureCandidateContext(snapshot, state.subtitles, range.startIdx, range.endIdx);
        if (recommendedRange) return candidateContextSnapshot(snapshot, snapshot.context, recommendedRange.start, recommendedRange.end);
        return snapshot;
    },
    save: candidateApi.capture,
    saved: async () => {
        showToast(t("candidateSaved"), "success");
        await candidatePanel.refresh();
    },
});

export async function captureSelectedCandidate(): Promise<void> {
    if (document.querySelector("#fragment:not([hidden])")) return;
    try {
        await captureCandidate(getCleanSelectedText(), getSubtitleIndexFromSelection());
    } catch (error) {
        reportError(error);
    }
}

if (!document.documentElement.hasAttribute("data-lan")) {
    void candidatePanel.refresh().catch(reportError);
    window.addEventListener("focus", () => {
        if (!candidateReview.isBusy()) void candidatePanel.refresh().catch(reportError);
    });
}
