import { normalizeHighlightWord } from "../highlighter/word-status-store.js";
import { excludePlayerSeriesName } from "./episode-navigation.js";
import { apiJson } from "../core/api.js";
import { video } from "../core/dom.js";
import { state } from "../core/state.js";
import { t } from "../core/translate.js";
import { captureCandidate } from "./candidate-bindings.js";
import { writeMachineSettings } from "../core/machine-settings.js";
import { reportError } from "./toast.js";
import { showActionToast, showToast } from "./ui.js";

export interface PlayerMiningRecommendation {
    id: string;
    episodeId: number;
    trackId: number | null;
    targetId: string;
    word: string;
    reading: string;
    sentence: string;
    start: number;
    end: number;
    anchorStart: number;
    anchorEnd: number;
    unknownCount: number;
    seriesCount: number;
    Q: number;
    score: number;
    reasons: string[];
}

interface PlayerRecommendationsResponse {
    [key: string]: unknown;
    ok?: boolean;
    recommendations?: PlayerMiningRecommendation[];
    error?: string;
}

const REASON_KEYS = {
    i_plus_1: "rec_i_plus_1",
    repeated_single_unknown: "rec_repeated_single_unknown",
    complete_predicate: "rec_complete_predicate",
    conversational_complete: "rec_conversational_complete",
    short_complete_predicate: "rec_short_complete_predicate",
    very_short: "rec_very_short",
    long_sentence: "rec_long_sentence",
    very_long_sentence: "rec_very_long_sentence",
    incomplete_continuation: "rec_incomplete_continuation",
    open_punctuation: "rec_open_punctuation",
    ellipsis_or_cutoff: "rec_ellipsis_or_cutoff",
    reaction_only: "rec_reaction_only",
    leading_connective: "rec_leading_connective",
    demonstrative_reference: "rec_demonstrative_reference",
    heavy_proper_names: "rec_heavy_proper_names",
    depends_on_neighbor: "rec_depends_on_neighbor",
    multiple_speakers: "rec_multiple_speakers",
    filler_or_repeated_marks: "rec_filler_or_repeated_marks",
    mixed_language: "rec_mixed_language",
    suspected_non_dialogue: "rec_suspected_non_dialogue",
    repeated_phrase: "rec_repeated_phrase",
    complex_structure: "rec_complex_structure",
} as const;

function formatReason(reason: string): string {
    const key = REASON_KEYS[reason as keyof typeof REASON_KEYS];
    if (key) return t(key);
    if (reason.startsWith("i_plus_")) return `i+${reason.slice(7)}`;
    return reason;
}

export function createMiningModeController() {
    let enabled = false;
    let loadedSource = "";
    let recommendations: PlayerMiningRecommendation[] = [];
    let activeRecId: string | null = null;
    let dismissedRangeId: string | null = null;
    let savedTargets = new Set<string>();
    let loading: AbortController | undefined;
    let loadingSource = "";
    let failedSource = "";
    const source = () => state.currentLibraryEpisodeId && state.currentLibrarySubtitleFileId
        ? `${state.currentLibraryEpisodeId}:${state.currentLibrarySubtitleFileId}` : "";

    const settingsCheckbox = document.getElementById("miningHintsEnabled") as HTMLInputElement | null;
    let hintBox: HTMLDivElement | null = null;

    const hideHint = () => {
        hintBox?.remove();
        hintBox = null;
        activeRecId = null;
    };

    const renderHint = (rec: PlayerMiningRecommendation) => {
        hideHint();
        activeRecId = rec.id;
        const word = rec.reading && rec.reading !== rec.word
            ? `${rec.word} (${rec.reading})`
            : rec.word;

        const reasonText = rec.reasons.slice(0, 2).map(formatReason);
        reasonText.push(`${rec.seriesCount}×`);
        reasonText.push(`${Math.round(rec.score)}/100`);
        const message = [t("miningHintTitle"), word, ...reasonText].join(" · ");

        const save = () => {
            if (source() !== loadedSource) return;
            const savingSource = loadedSource;
            const cueTolerance = 0.06;
            const subIdx = state.subtitles.findIndex(cue => Math.abs(cue.start - rec.anchorStart) < cueTolerance && Math.abs(cue.end - rec.anchorEnd) < cueTolerance);
            const first = state.subtitles.findIndex(cue => Math.abs(cue.start - rec.start) < cueTolerance);
            const last = state.subtitles.findIndex((cue, index) => index >= subIdx && Math.abs(cue.end - rec.end) < cueTolerance);
            if (subIdx < 0 || first < 0 || first > subIdx || last < subIdx) {
                showToast(t("candidateSelectWord"), "info");
                return;
            }
            saveBtn.disabled = true;
            void captureCandidate(rec.word, subIdx, { start: first, end: last }, rec.id)
                .then((saved) => {
                    if (!saved) { saveBtn.disabled = false; return; }
                    if (source() !== savingSource || loadedSource !== savingSource) return;
                    savedTargets.add(rec.targetId);
                    dismissedRangeId = rec.id;
                    if (activeRecId === rec.id) hideHint();
                })
                .catch((error) => { saveBtn.disabled = false; reportError(error); });
        };
        hintBox = showActionToast(message, [
            {label: t("miningSave"), onClick: save, dismissOnClick: false},
            {label: t("seriesNamesExclude"), onClick: () => { void excludePlayerSeriesName(rec.word).catch(reportError); }, dismissOnClick: false},
            {label: t("miningNext"), onClick: jumpToNext, dismissOnClick: false},
            {label: t("close"), onClick: () => { dismissedRangeId = rec.id; hideHint(); }, dismissOnClick: false}
        ]);
        hintBox.id = "miningRecommendationHint";
        hintBox.classList.add("mp-toast-action-inline");
        hintBox.setAttribute("role", "status");
        hintBox.setAttribute("aria-live", "polite");
        const saveBtn = hintBox.querySelector<HTMLButtonElement>(".mp-toast-action-button")!;
    };

    const available = () => recommendations.filter((r) => !savedTargets.has(r.targetId));

    const matchAtTime = (time: number): PlayerMiningRecommendation | null => {
        const list = available().filter((r) => time >= r.start && time <= r.end);
        if (!list.length) return null;
        list.sort((a, b) => b.score - a.score);
        return list[0];
    };

    const jumpToNext = () => {
        const list = available().slice().sort((a, b) => a.start - b.start);
        if (!list.length) {
            showToast(t("miningNoSuggestions"), "info");
            return;
        }
        const now = video.currentTime - state.globalSubDelay;
        const next = list.find((r) => r.start > now + 0.25) || list[0];
        dismissedRangeId = null;
        video.currentTime = Math.max(0, next.start + state.globalSubDelay);
        renderHint(next);
    };

    const ensureLoaded = async () => {
        const epId = state.currentLibraryEpisodeId;
        const trackId = state.currentLibrarySubtitleFileId;
        const key = source();
        if (!key || loadedSource === key || failedSource === key || (loading && loadingSource === key)) return;
        loading?.abort();
        const controller = new AbortController();
        loading = controller;
        loadingSource = key;
        try {
            const { response, data } = await apiJson<PlayerRecommendationsResponse>(
                `/library/episodes/${encodeURIComponent(epId!)}/mining-recommendations`,
                { signal: controller.signal },
            );
            if (controller.signal.aborted || source() !== key) return;
            if (response.ok && Array.isArray(data.recommendations)) {
                loadedSource = key;
                recommendations = data.recommendations.filter(rec => String(rec.trackId) === String(trackId));
                savedTargets = new Set();
                if (enabled && !recommendations.length) {
                    showToast(t("miningNoSuggestions"), "info");
                }
            } else failedSource = key;
        } catch {
            if (!controller.signal.aborted) failedSource = key;
        } finally {
            if (loading === controller) {
                loading = undefined;
            }
        }
    };

    const onTimeUpdate = () => {
        if (!enabled) return;
        if (source() !== loadedSource) {
            hideHint();
            dismissedRangeId = null;
            void ensureLoaded().then(() => { if (loadedSource === source()) onTimeUpdate(); });
            return;
        }
        const match = matchAtTime(video.currentTime - state.globalSubDelay);
        if (!match) {
            if (activeRecId !== null) hideHint();
            dismissedRangeId = null;
            return;
        }
        if (match.id === activeRecId || match.id === dismissedRangeId) return;
        renderHint(match);
    };

    const setEnabled = (next: boolean, options: { silent?: boolean; persist?: boolean } = {}) => {
        enabled = next;
        if (settingsCheckbox) settingsCheckbox.checked = enabled;
        if (options.persist) writeMachineSettings({ miningHintsEnabled: enabled });
        if (!enabled) {
            loading?.abort();
            loading = undefined;
            loadedSource = "";
            recommendations = [];
            dismissedRangeId = null;
            hideHint();
            return;
        }
        failedSource = "";
        if (!options.silent) showToast(t("miningModeOn"), "info", 1800);
        void ensureLoaded().then(() => onTimeUpdate());
    };

    const syncFromSettings = () => {
        if (!settingsCheckbox) return;
        setEnabled(settingsCheckbox.checked, { silent: true });
    };

    settingsCheckbox?.addEventListener("change", () => setEnabled(settingsCheckbox.checked, { silent: true, persist: true }));
    video.addEventListener("timeupdate", onTimeUpdate);
    video.addEventListener("loadedmetadata", onTimeUpdate);
    document.addEventListener("series-names-changed", (event) => {
        const names = new Set((event as CustomEvent<string[]>).detail.map(normalizeHighlightWord));
        recommendations = recommendations.filter(rec => !names.has(normalizeHighlightWord(rec.word)));
        dismissedRangeId = null; hideHint();
        showToast(t("seriesNamesStale"), "info");
    });
    document.addEventListener("known-basic-changed", () => {
        loading?.abort();
        loading = undefined;
        loadedSource = failedSource = "";
        recommendations = [];
        hideHint();
        onTimeUpdate();
    });
    document.addEventListener("subtitle-track-changed", () => {
        if (!source()) {
            loading?.abort();
            loading = undefined;
            loadedSource = "";
            failedSource = "";
            recommendations = [];
            dismissedRangeId = null;
            hideHint();
            return;
        }
        onTimeUpdate();
    });

    return { setEnabled, syncFromSettings, jumpToNext, ensureLoaded };
}
