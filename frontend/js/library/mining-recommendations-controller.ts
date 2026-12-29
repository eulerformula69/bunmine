import { audioCheckButton } from "./recommendation-audio.js";
import { miningScope, readMiningFilters, type MiningForecastStart } from "./mining-scope.js";
import { episodeScopeText, scopeQuery } from "./episode-range.js";
import { showToast } from "../core/notifications.js";
import { normalizeHighlightWord } from "../highlighter/word-status-store.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";
import { formatTime } from "../core/formatters.js";
import { pollLibraryJob } from "./job-polling.js";
import { libraryStartJob } from "./library-api.js";
import { lt } from "./library-i18n.js";
import { currentOpenedSeriesState } from "./library-state.js";
import { LibraryJobData } from "./library-types.js";
import { bindLibraryKnownBasicSelection } from "./known-basic-selection.js";

export interface MiningRecommendation {
    id: string;
    episodeId: number;
    episode: string;
    trackId: number | null;
    targetId: string;
    word: string;
    surface: string;
    reading: string;
    status: string;
    sentence: string;
    start: number;
    end: number;
    anchorStart: number;
    anchorEnd: number;
    rangeStart: number;
    rangeEnd: number;
    wordStart: number;
    wordEnd: number;
    unknownCount: number;
    uniqueUnknownCount: number;
    seriesCount: number;
    episodeCount: number;
    futureOccurrences: number;
    D: number;
    Q: number;
    quality: { L: number; C: number; I: number; T: number; G: number };
    F_series: number;
    F_general: number | null;
    generalFrequencyKnown: boolean;
    score: number;
    reasons: string[];
}

export interface MiningRecommendationGroup {
    targetId: string;
    word: string;
    reading: string;
    seriesCount: number;
    episodeCount: number;
    best: MiningRecommendation;
    alternatives: MiningRecommendation[];
}

export interface MiningRecommendationsResponse {
    ok: boolean;
    episodeIds?: number[];
    analyzedEpisodeCount?: number;
    subtitleEpisodeCount?: number;
    seriesId: number;
    title: string;
    revision: string;
    heuristicsVersion: string;
    totalRecommendations: number;
    uniqueTargets: number;
    recommendations: MiningRecommendation[];
    groups: MiningRecommendationGroup[];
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

export function formatRecommendationReason(reason: string): string {
    const key = REASON_KEYS[reason as keyof typeof REASON_KEYS];
    if (key) return lt(key);
    if (reason.startsWith("i_plus_")) return `i+${reason.slice(7)}`;
    return reason;
}

function el(tag: string, cls = "", text = ""): HTMLElement {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text) node.textContent = text;
    return node;
}

function renderExample(rec: MiningRecommendation): HTMLElement {
    const card = el("div", "recommendation-example");

    const sentence = el("p", "recommendation-sentence", rec.sentence);
    const meta = el("div", "recommendation-meta");
    meta.append(
        el("span", "rec-badge rec-badge-score", `${lt("recommendationsScore")}: ${rec.score.toFixed(1)}`),
        el("span", "rec-badge", `i+${rec.unknownCount}`),
        el("span", "rec-badge", `Q ${rec.Q.toFixed(0)}`),
        el("span", "rec-badge", `D ${rec.D.toFixed(0)}`),
        el("span", "rec-badge", `${lt("recommendationsSeriesFreq")}: ${rec.seriesCount}`),
        el("span", "rec-badge", lt("recommendationsNextOccurrences", { count: rec.futureOccurrences })),
        el("span", "rec-time", `${rec.episode} · ${formatTime(rec.start)}`),
    );

    const reasons = el("div", "recommendation-reasons");
    for (const reason of rec.reasons.slice(0, 4)) {
        reasons.append(el("span", "rec-reason", formatRecommendationReason(reason)));
    }

    const actions = el("div", "recommendation-actions");
    const link = document.createElement("a");
    link.className = "button secondary";
    link.href = `/player?episodeId=${encodeURIComponent(rec.episodeId)}&t=${encodeURIComponent(rec.start)}`;
    link.textContent = lt("recommendationsOpenPlayer");
    const seriesId = currentOpenedSeriesState.value?.id;
    const { id, word, episodeId, trackId, start, end, anchorStart, anchorEnd } = rec;
    const scene = JSON.stringify({ id, word, episodeId, trackId, sentence: rec.sentence, start, end, anchorStart, anchorEnd });
    const base = `/library/series/${seriesId}/mining-recommendations`;
    const save = el("button", "button primary", lt("saveCandidate")) as HTMLButtonElement;
    save.type = "button";
    save.addEventListener("click", async () => {
        save.disabled = true;
        try {
            const result = await apiJson(base + "/save", {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: scene,
            });
            if (!result.response.ok || !result.data.ok) throw Error(getApiErrorMessage(result.data));
            save.textContent = lt("candidateSavedShort");
            document.dispatchEvent(new CustomEvent("mining-saved", { detail: { seriesId, word: rec.word } }));
        } catch (error) {
            save.disabled = false;
            showToast(String(error), "error", 6000);
        }
    });
    actions.append(audioCheckButton(base + "/audio", scene), link, save);

    card.append(sentence, meta, reasons, actions);
    return card;
}

function renderRecommendations(
    output: HTMLElement,
    groups: MiningRecommendationGroup[],
    available: number,
    excludeName: (word: string, button: HTMLButtonElement) => Promise<void>,
): void {
    output.replaceChildren();
    if (!groups.length) {
        output.append(el("p", "muted", lt("recommendationsEmpty")));
        return;
    }

    const list = el("div", "recommendations-list");
    const visible = groups.slice(0, 200);
    output.append(el("p", "muted", lt("recommendationsShown", {shown: visible.length, total: available})));
    for (const group of visible) {
        const item = el("article", "recommendation-card");
        const header = el("header", "recommendation-header");
        const wordWrap = el("div", "recommendation-word");
        wordWrap.append(el("strong", "", group.word));
        if (group.reading && group.reading !== group.word) {
            wordWrap.append(el("span", "muted", ` (${group.reading})`));
        }
        const score = el("span", "recommendation-score", group.best.score.toFixed(1));
        const exclude = el('button', 'button secondary', lt("seriesNamesExclude")) as HTMLButtonElement;
        exclude.type = 'button';
        exclude.addEventListener('click', () => void excludeName(group.word, exclude));
        header.append(wordWrap, score, exclude);
        item.append(header, renderExample(group.best));

        if (group.alternatives.length) {
            const details = document.createElement("details");
            details.className = "recommendation-alternatives";
            const summary = document.createElement("summary");
            summary.textContent = lt("recommendationsMore", { count: group.alternatives.length });
            details.append(summary);
            for (const alt of group.alternatives) {
                details.append(renderExample(alt));
            }
            item.append(details);
        }
        list.append(item);
    }
    output.append(list);
}

export function bindMiningRecommendations(): void {
    const output = document.getElementById("recommendationsOutput");
    const status = document.getElementById("recommendationsStatus");
    const scopeSummary = document.getElementById("recommendationsScope");
    const loadBtn = document.getElementById("recommendationsLoad") as HTMLButtonElement | null;
    const forecastBtn = document.getElementById("recommendationsSimulate") as HTMLButtonElement | null;
    const maxUnknownSelect = document.getElementById("recommendationsMaxUnknown") as HTMLSelectElement | null;
    const minScoreInput = document.getElementById("recommendationsMinScore") as HTMLInputElement | null;
    const minQInput = document.getElementById("recommendationsMinQ") as HTMLInputElement | null;
    if (!output) return;
    bindLibraryKnownBasicSelection(output);

    const scope = miningScope("recommendations");
    let lastKey = "";
    let active: AbortController | undefined;
    let lastGroups: MiningRecommendationGroup[] = [];
    let lastSeriesId = "";
    let lastRevision = "";
    let activeSeriesId = "";
    let debounce: number | undefined;
    let available = 0;
    let ready: MiningForecastStart | undefined;
    let reportedScope: Pick<MiningRecommendationsResponse, "episodeIds" | "analyzedEpisodeCount" | "subtitleEpisodeCount"> | undefined;
    let pendingChanges = 0;
    const savedWords = new Set<string>();
    let excludedNames = new Set<string>();
    let savingNames = 0;
    const refreshButton = el("button", "button secondary") as HTMLButtonElement;
    refreshButton.type = "button";
    refreshButton.hidden = true;
    output.before(refreshButton);
    const updatePending = () => {
        refreshButton.hidden = !pendingChanges;
        refreshButton.disabled = !!active || savingNames > 0;
        refreshButton.textContent = lt("seriesNamesRecalculate", { count: pendingChanges });
        if (loadBtn) loadBtn.disabled = !!active || savingNames > 0;
        if (forecastBtn) forecastBtn.disabled = !ready || !available || !!active || !!pendingChanges || savingNames > 0;
        if (pendingChanges && status) status.textContent = lt("recommendationsStale");
    };

    const applyFilters = () => {
        if (lastRevision) {
            const visible = lastGroups.filter(group => {
                const word = normalizeHighlightWord(group.word);
                return !excludedNames.has(word) && !savedWords.has(word);
            });
            renderRecommendations(output, visible, available, excludeName);
        }
    };

    document.addEventListener("library-known-basic-added", () => {
        if (String(currentOpenedSeriesState.value?.id ?? "") !== lastSeriesId || !lastRevision) return;
        pendingChanges++;
        updatePending();
        active?.abort();
        active = undefined;
        void load(true);
    });

    const load = async (force = false) => {
        const series = currentOpenedSeriesState.value;
        if (!series) {
            active?.abort();
            output.replaceChildren();
            if (status) status.textContent = "";
            lastGroups = [];
            lastSeriesId = "";
            lastRevision = "";
            return;
        }
        const id = String(series.id);
        const selection = scope.selection();
        if (scopeSummary) scopeSummary.textContent = scope.describe();
        const filters = readMiningFilters("recommendations");
        if (!selection || !filters) { ready = undefined; updatePending(); return; }
        const { episodeIds } = selection;
        const projection = JSON.stringify(filters);
        const storageKey = `bunmine.recommendations.v2.${id}.` + episodeIds.join("-");
        const key = storageKey + projection;
        const showScope = () => {
            if (scopeSummary) scopeSummary.textContent = episodeScopeText(reportedScope?.episodeIds ?? episodeIds,
                reportedScope?.analyzedEpisodeCount, reportedScope?.subtitleEpisodeCount);
        };
        if (savingNames || (!force && active && activeSeriesId === key)) return;
        active?.abort();
        ready = undefined;
        const controller = new AbortController();
        active = controller;
        activeSeriesId = key;
        const signal = controller.signal;
        if (lastSeriesId !== id || lastKey !== key) {
            lastKey = key;
            if (lastSeriesId !== id) savedWords.clear();
            lastSeriesId = id;
            pendingChanges = 0;
            excludedNames.clear();
            lastRevision = "";
            lastGroups = [];
            available = 0;
            reportedScope = undefined;
            output.replaceChildren();
            try {
                const saved = JSON.parse(localStorage.getItem(storageKey) || "null");
                if (saved?.projection === projection && typeof saved.revision === "string" && Array.isArray(saved.groups)) {
                    lastRevision = saved.revision;
                    lastGroups = saved.groups;
                    available = saved.available ?? saved.groups.length;
                    reportedScope = saved.scope;
                    showScope();
                    applyFilters();
                }
            } catch { /* Optional storage. */ }
        }
        if (status) status.textContent = lastRevision ? "" : lt("preparingReport");
        updatePending();

        try {
            if (!force && lastRevision) {
                const rev = await apiJson<{ revision?: string }>(
                    `/library/series/${encodeURIComponent(series.id)}/mining-recommendations/revision?${scopeQuery({episodeIds, start: 1, count: 0})}`,
                    { signal },
                );
                if (signal.aborted) return;
                if (rev.response.ok && rev.data.revision && rev.data.revision === lastRevision) {
                    ready = {episodeIds, filters, revision: lastRevision};
                    if (status) status.textContent = "";
                    showScope();
                    applyFilters();
                    return;
                }
            }

            if (status) status.textContent = lt("preparingReport");
            const started = await libraryStartJob(
                `/library/series/${encodeURIComponent(series.id)}/mining-recommendations`,
                {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({mode: "tools", maxExamples: 3, episodeIds, ...filters}),
                },
            );
            const job = started.data.job as LibraryJobData["job"];
            if (!started.response.ok || !job?.id) {
                throw new Error(getApiErrorMessage(started.data, lt("reportFailed")));
            }
            const result = (await pollLibraryJob(job.id, {
                subscription: job.subscription,
                failureMessage: lt("reportFailed"),
                signal,
            })) as unknown as MiningRecommendationsResponse;
            if (signal.aborted) return;
            if (!result?.ok || !Array.isArray(result.groups)) {
                throw new Error(result?.error || lt("reportFailed"));
            }
            lastSeriesId = id;
            lastRevision = result.revision || "";
            lastGroups = result.groups;
            available = result.uniqueTargets ?? result.groups.length;
            if (lastRevision) ready = {episodeIds: result.episodeIds ?? episodeIds, filters, revision: lastRevision};
            reportedScope = {episodeIds: result.episodeIds ?? episodeIds, analyzedEpisodeCount: result.analyzedEpisodeCount,
                subtitleEpisodeCount: result.subtitleEpisodeCount};
            showScope();
            pendingChanges = 0;
            savedWords.clear();
            excludedNames.clear();
            try { localStorage.setItem(storageKey, JSON.stringify({projection, revision: lastRevision, groups: lastGroups, available, scope: reportedScope})); } catch { /* Optional storage. */ }
            if (status) status.textContent = "";
            applyFilters();
        } catch (error) {
            if (!signal.aborted) {
                const message = error instanceof Error ? error.message : lt("reportFailed");
                if (status) status.textContent = message;
            }
        } finally {
            if (active === controller) {
                if (loadBtn) loadBtn.disabled = false;
                active = undefined;
                updatePending();
            }
        }
    };

    const refreshNames = (id: string, names: string[], count: number) => {
        if (String(currentOpenedSeriesState.value?.id) !== id) return;
        active?.abort();
        active = undefined;
        excludedNames = new Set(names.map(normalizeHighlightWord));
        pendingChanges += count;
        updatePending();
    };
    refreshButton.addEventListener("click", () => void load(true));
    const excludeName = async (word: string, button: HTMLButtonElement) => {
        const id = String(currentOpenedSeriesState.value?.id ?? "");
        if (!id || id !== lastSeriesId) return;
        button.disabled = true;
        savingNames++; updatePending();
        try {
            const saved = await apiJson<{ names: string[] }>(`/library/series/${encodeURIComponent(id)}/names`, {
                method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: word }),
            });
            if (!saved.response.ok) throw new Error(lt("seriesNamesError"));
            refreshNames(id, saved.data.names, 1);
            for (const card of Array.from(output.querySelectorAll<HTMLElement>(".recommendation-card"))) {
                const word = card.querySelector(".recommendation-word strong")?.textContent;
                if (excludedNames.has(normalizeHighlightWord(word))) card.remove();
            }
        } catch (error) { if (status) status.textContent = String(error); }
        finally { button.disabled = false; savingNames--; updatePending(); }
    };

    const namesButton = el("button", "button secondary", lt("seriesNamesTitle")) as HTMLButtonElement;
    namesButton.type = "button";
    output.before(namesButton);
    const dialog = document.createElement("dialog");
    const editor = document.createElement("textarea");
    editor.rows = 10;
    editor.cols = 36;
    editor.setAttribute("aria-label", lt("seriesNamesHelp"));
    const save = el("button", "button", lt("seriesNamesSave")) as HTMLButtonElement;
    const cancel = el("button", "button secondary", lt("seriesNamesCancel")) as HTMLButtonElement;
    const message = el("p", "muted");
    dialog.append(el("h3", "", lt("seriesNamesTitle")), el("p", "", lt("seriesNamesHelp")), editor, message, save, cancel);
    document.body.append(dialog);
    let editingId = "";
    cancel.addEventListener("click", () => dialog.close());
    namesButton.addEventListener("click", async () => {
        const id = String(currentOpenedSeriesState.value?.id ?? "");
        if (!id) return;
        namesButton.disabled = true;
        try {
            const current = await apiJson<{ names: string[] }>(`/library/series/${encodeURIComponent(id)}/names`);
            if (!current.response.ok) throw new Error(lt("seriesNamesError"));
            if (String(currentOpenedSeriesState.value?.id) !== id) return;
            editingId = id;
            editor.value = current.data.names.join("\n");
            message.textContent = "";
            dialog.showModal();
        } catch (error) { if (status) status.textContent = String(error); }
        finally { namesButton.disabled = false; }
    });
    save.addEventListener("click", async () => {
        const id = editingId;
        if (String(currentOpenedSeriesState.value?.id) !== id) { dialog.close(); return; }
        save.disabled = true;
        cancel.disabled = true;
        savingNames++; updatePending();
        try {
            const saved = await apiJson<{ names: string[] }>(`/library/series/${encodeURIComponent(id)}/names`, {
                method: "PUT", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ names: editor.value.split(/[,、\n]/).map(x => x.trim()).filter(Boolean) }),
            });
            if (!saved.response.ok) throw new Error(lt("seriesNamesError"));
            dialog.close();
            refreshNames(id, saved.data.names, 1);
            applyFilters();
        } catch (error) { message.textContent = String(error); }
        finally { save.disabled = false; cancel.disabled = false; savingNames--; updatePending(); }
    });

    document.addEventListener("mining-saved", event => {
        const { seriesId, word } = (event as CustomEvent).detail;
        if (String(seriesId) !== lastSeriesId) return;
        active?.abort();
        active = undefined;
        savedWords.add(normalizeHighlightWord(word));
        pendingChanges++;
        updatePending();
        applyFilters();
        showToast(lt("candidateSavedShort"), "success");
    });
    for (const input of [scope.from, scope.length]) {
        input.addEventListener("change", () => {
            clearDebounce();
            ready = undefined;
            active?.abort();
            active = undefined;
            lastRevision = "";
            output.replaceChildren();
            updatePending();
            void load(true);
        });
    }
    function clearDebounce() {
        if (debounce !== undefined) window.clearTimeout(debounce);
        debounce = undefined;
    }
    function changeFilters() {
        ready = undefined;
        active?.abort();
        active = undefined;
        output?.replaceChildren();
        clearDebounce();
        if (status) status.textContent = lt("preparingReport");
        updatePending();
        debounce = window.setTimeout(() => { debounce = undefined; void load(false); }, 180);
    }
    forecastBtn?.addEventListener("click", () => {
        if (ready && !forecastBtn.disabled) {
            document.dispatchEvent(new CustomEvent<MiningForecastStart>("simulation-recommendations-selection", { detail: ready }));
        }
    });
    scope.frequency.addEventListener("input", changeFilters);
    loadBtn?.addEventListener("click", () => { clearDebounce(); void load(true); });
    maxUnknownSelect?.addEventListener("change", changeFilters);
    minScoreInput?.addEventListener("input", changeFilters);
    minQInput?.addEventListener("input", changeFilters);
    document.addEventListener("vocabulary-synced", () => {
        const visible = !document.getElementById("toolsTab")?.classList.contains("hidden") &&
            !document.getElementById("tool-panel-recommendations")?.classList.contains("hidden");
        const hadSource = Boolean(lastRevision);
        clearDebounce();
        ready = undefined;
        active?.abort();
        active = undefined;
        updatePending();
        if (visible && hadSource) void load(false);
    });
    document.addEventListener("recommendations-tools-opened", () => { clearDebounce(); void load(false); });
    updatePending();
    document.addEventListener("coverage-series-changed", () => {
        if (String(currentOpenedSeriesState.value?.id ?? "") !== lastSeriesId) {
            clearDebounce();
            ready = undefined;
            active?.abort();
            active = undefined;
            if (loadBtn) loadBtn.disabled = false;
            lastRevision = "";
            lastSeriesId = "";
            scope.reset();
            reportedScope = undefined;
            if (scopeSummary) scopeSummary.textContent = scope.describe();
            pendingChanges = 0;
            savedWords.clear();
            excludedNames.clear();
            updatePending();
            lastGroups = [];
            output.replaceChildren();
            if (status) status.textContent = "";
        }
        if (!pendingChanges && !document.getElementById("toolsTab")?.classList.contains("hidden") &&
            !document.getElementById("tool-panel-recommendations")?.classList.contains("hidden")) void load();
    });
}
