import { createKnownBasicActions } from "./known-basic-actions.js";
import { refreshWordSearch } from "../subtitles/search-controller.js";
import { getJapaneseAnalysisSync, prefetchJapaneseAnalysis } from "../japanese/backend-analysis.js";
import { getSubtitleDisplayText } from "../subtitles/display-text.js";

import { apiJson } from "../core/api.js";

import { t } from "../core/translate.js";
import { hideAddKnownBasicButton,showToast } from "./ui.js";

import { clearRuntimeWordStatuses, addRuntimeKnownBasicWord,ankiRuntimeWordStatusMap } from "../highlighter/word-status-store.js";

import { getCurrentSubtitle,getPrimarySubtitleIndex } from "../subtitles/timing.js";

import { video } from "../core/dom.js";

import { collectSubtitleCandidates,ensureStatusesForCandidates,ensureStatusesForSubtitleText,rerenderCurrentSubtitleWithAnkiHighlighter } from "../highlighter/anki-highlighter.js";

import { createRuntimePrefetchController } from "./runtime-prefetch.js";

import { state } from "../core/state.js";

import { getHighlightWordFieldNames,loadHighlightWordIndexes,refreshKnownAnkiWordFromNote } from "../highlighter/word-index-sync.js";

import { getSubtitleContextSelection } from "../subtitles/context-range.js";

import { createAnkiMediaController } from "./anki-actions.js";

import { candidateExports } from "./candidate-bindings.js";

import { getCurrentVideoPayload } from "../video/media-payload.js";

import { getValidatedVolume } from "../video/audio-preview.js";

export const knownBasicActions = createKnownBasicActions({
    tokenize: async (text) => {
        await prefetchJapaneseAnalysis([text]);
        const analysis = getJapaneseAnalysisSync(text);
        if (!analysis?.complete) throw new Error("Incomplete Sudachi analysis");
        return analysis.tokens;
    },
    request: apiJson,
    translate: t,
    toast: showToast,
    onUndo: async () => {
        clearRuntimeWordStatuses();
        document.dispatchEvent(new Event("known-basic-changed"));
        await loadHighlightWordIndexes({ force: true });
        rerenderCurrentSubtitleWithAnkiHighlighter();
    },
    markMature: (word) => {
        addRuntimeKnownBasicWord?.(word);
        document.dispatchEvent(new Event("known-basic-changed"));
        rerenderCurrentSubtitleWithAnkiHighlighter();
    },
    hideButton: hideAddKnownBasicButton,
    clearSelection: () => window.getSelection()?.removeAllRanges(),
});

export const addWordToKnownBasic = knownBasicActions.addWord;

export const runtimePrefetchController = createRuntimePrefetchController({
    state: state,
    getSubtitles: () => state.subtitles,
    getCurrentSubtitle: () => getCurrentSubtitle?.(),
    loadWordIndexes: () => loadHighlightWordIndexes?.() || Promise.resolve(),
    analyzeTexts: (texts, isCurrent, priority) => prefetchJapaneseAnalysis(
        texts.flatMap((text) => [text, getSubtitleDisplayText(text)]), isCurrent, priority
    ),
    collectCandidates: (text) => collectSubtitleCandidates(getSubtitleDisplayText(text)),
    hasStatus: (candidate) => ankiRuntimeWordStatusMap.has(candidate),
    ensureStatuses: ensureStatusesForCandidates,
    rerender: () => {
        rerenderCurrentSubtitleWithAnkiHighlighter();
        refreshWordSearch();
    },
});

export async function prefetchRuntimeStatusesForAllSubtitles(options = {}) {
    await runtimePrefetchController.prefetch(options);
}

export function getActiveSubtitleIndex() {
    return getPrimarySubtitleIndex();
}

export const ankiMediaController = createAnkiMediaController({
    validateExportSnapshot: (snapshot) => candidateExports.validate(snapshot),
    translate: t,
    getVideoPayload: getCurrentVideoPayload,
    getVideoCurrentTime: () => video.currentTime,
    getValidatedVolume,
    getActiveSubtitleIndex,
    getSubtitleStart: (index) => state.subtitles[index].start,
    getSubtitleContext: getSubtitleContextSelection,
    getGlobalSubtitleDelay: () => state.globalSubDelay,
    resetRuntimeHighlightPrefetch: () => {
        state.runtimePrefetchWindowStart = -1;
        state.runtimePrefetchWindowEnd = -1;
        state.runtimeNextPrefetchStart = 0;
        state.runtimeHighlightPrefetchReady = false;
    },
    refreshKnownWord: (payload) => refreshKnownAnkiWordFromNote?.(payload),
    getHighlightWordFields: () => getHighlightWordFieldNames?.(),
    ensureSubtitleStatuses: ensureStatusesForSubtitleText,
    prefetchSubtitleStatuses: () => {
        prefetchRuntimeStatusesForAllSubtitles({ silent: true });
    }
});

export const buildCurrentAnkiMediaSnapshot = ankiMediaController.buildSnapshot;

export const updateAnkiNoteWithSnapshot = ankiMediaController.updateNote;
