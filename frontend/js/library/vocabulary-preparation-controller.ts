import { preparationStorage } from "./vocabulary-preparation-storage.js";
import { runPreparationJob, type PreparationOperation } from "./vocabulary-preparation-api.js";
import { lt } from "./library-i18n.js";
import { eligibleEpisodes, episodeScopeText, fillEpisodeSelect, scopeKey, scopePayload, scopeQuery, selectedEpisodeIds } from "./episode-range.js";
import { currentOpenedSeriesState } from "./library-state.js";
import { apiJson } from "../core/api.js";

import type { Report, Scope, SavedPlan } from "./vocabulary-preparation-model.js";
import { visibleRows, planProgress } from "./vocabulary-preparation-model.js";
import { renderPreparationRows, renderPreview, renderApply } from "./vocabulary-preparation-view.js";
import { bindLibraryKnownBasicSelection } from "./known-basic-selection.js";

export function bindVocabularyPreparation() {
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const status = byId("preparationStatus");
    if (!status) return;
    const jobProgress = byId<HTMLProgressElement>("preparationJobProgress");
    const results = byId("preparationResults"), body = byId("preparationRows"), details = byId("preparationDetails");
    bindLibraryKnownBasicSelection(body);
    const start = byId<HTMLSelectElement>("preparationStart"), end = byId<HTMLSelectElement>("preparationEnd");
    const scopeSummary = byId("preparationScope");
    const minimum = byId<HTMLInputElement>("preparationMinimum");
    const loadButton = byId<HTMLButtonElement>("preparationLoad"), preview = byId<HTMLButtonElement>("preparationPreview");
    const simulate = byId<HTMLButtonElement>("preparationSimulate"), selection = byId("preparationSelection");
    const selectionNotice = document.createElement("span");
    selectionNotice.id = "preparationSelectionNotice";
    selectionNotice.className = "muted";
    selectionNotice.setAttribute("aria-live", "polite");
    selectionNotice.hidden = true;
    const removeUnavailable = document.createElement("button");
    removeUnavailable.id = "preparationRemoveUnavailable";
    removeUnavailable.type = "button";
    removeUnavailable.className = "button secondary";
    removeUnavailable.hidden = true;
    selection.after(selectionNotice, removeUnavailable);
    const save = byId<HTMLButtonElement>("preparationSave"), daily = byId<HTMLInputElement>("preparationDaily");
    const metricWords = byId("preparationMetricWords"), metricCards = byId("preparationMetricCards"), metricDays = byId("preparationMetricDays");
    const customCount = byId<HTMLInputElement>("preparationCustomCount");
    const planStatus = byId("preparationPlanStatus"), ankiStatus = byId("preparationAnkiStatus");
    const detailsPanel = byId("preparationDetailsPanel"), detailsTitle = byId("preparationDetailsTitle");
    const detailsClose = byId<HTMLButtonElement>("preparationDetailsClose");
    let report: Report | undefined, active: AbortController | undefined, plan: SavedPlan | undefined;
    let applying = false;
    let selected = new Set<string>();
    let selectionScopeKey: string | undefined;
    let sort = "frequency";
    const sortButtons = document.querySelectorAll<HTMLButtonElement>("[data-preparation-sort]");
    let scope: Scope = {start: 1, count: 0};
    let savedScope: Scope | undefined;
    function savedScopeUnavailable() {
        const ids = savedScope?.episodeIds;
        return !!ids && (!ids.length || ids.some(id => !eligibleEpisodes().some(episode => episode.id === id)));
    }
    function readScope(): Scope | null {
        if (savedScope) return savedScopeUnavailable() ? null : savedScope;
        const items = eligibleEpisodes();
        const first = items.findIndex(item => String(item.id) === start.value);
        if (first < 0) return null;
        const last = end.value ? items.findIndex(item => String(item.id) === end.value) : items.length - 1;
        if (last < first) return null;
        const count = end.value ? last - first + 1 : 0;
        const episodeIds = selectedEpisodeIds(start.value, count, items);
        return episodeIds ? {start: first + 1, count, episodeIds} : null;
    }
    function fillEnd() {
        const items = eligibleEpisodes();
        const first = items.findIndex(item => String(item.id) === start.value);
        fillEpisodeSelect(end, first < 0 ? [] : items.slice(first), lt("episodeRangeToEnd"));
    }
    function displayScope(value?: Report) {
        if (savedScopeUnavailable()) { scopeSummary.textContent = lt("episodeRangeUnavailable"); return; }
        const current = readScope();
        const ids = value?.episodeIds ?? current?.episodeIds;
        const legacy = current && !current.episodeIds ? lt("episodeRangeLegacyHint") : "";
        scopeSummary.textContent = [legacy, ids?.length
            ? episodeScopeText(ids, value?.analyzedEpisodeCount, value?.subtitleEpisodeCount)
            : !legacy ? lt("episodeRangeEmpty") : ""].filter(Boolean).join(" · ");
    }
    let detailsMode: "preview" | "apply" | undefined;
    let lastPreviewId: string | undefined;
    let savedSelectionSignature = "";
    const selectionSignature = () => JSON.stringify({scope, selected: [...selected].sort(), daily: Number(daily.value)});
    function hideDetails() {
        detailsMode = undefined;
        lastPreviewId = undefined;
        detailsPanel.classList.add("hidden");
        details.replaceChildren();
    }
    function closeDetails() {
        hideDetails();
        preview.focus();
    }
    function showDetails(mode: "preview" | "apply") {
        detailsMode = mode;
        detailsTitle.textContent = lt(mode === "apply" ? "preparationResult" : "preparationPreview");
        details.replaceChildren();
        detailsPanel.classList.remove("hidden");
        detailsTitle.focus();
    }
    let addonCheck: AbortController | undefined;
    function setAnkiStatus(key: "preparationAnkiUnchecked" | "preparationAnkiReady" | "preparationAnkiUnavailable" | "preparationAddonChecking" | "preparationAddonDisconnected", state: string) {
        ankiStatus.dataset.i18n = key;
        ankiStatus.textContent = lt(key);
        ankiStatus.dataset.state = state;
    }
    async function checkAddon() {
        addonCheck?.abort();
        const controller = new AbortController();
        addonCheck = controller;
        setAnkiStatus("preparationAddonChecking", "unknown");
        try {
            const {response, data} = await apiJson("/library/vocabulary-preparation/addon-status", {signal: controller.signal});
            if (controller.signal.aborted) return;
            const state = response.ok ? (data as {status?: string}).status : "unknown";
            if (state === "ready") setAnkiStatus("preparationAnkiReady", "ready");
            else if (state === "unavailable") setAnkiStatus("preparationAnkiUnavailable", "error");
            else if (state === "disconnected") setAnkiStatus("preparationAddonDisconnected", "error");
            else setAnkiStatus("preparationAnkiUnchecked", "unknown");
        } catch {
            if (!controller.signal.aborted) setAnkiStatus("preparationAnkiUnchecked", "unknown");
        }
    }
    const getProgress = () => planProgress(plan, report);
    const storage = () => preparationStorage(currentOpenedSeriesState.value?.id);
    const visible = () => visibleRows(report, Number(minimum.value), sort);
    // The filter changes what is displayed, not the plan or the queue order.
    const selectedRows = () => visibleRows(report, 0, sort).filter(row => selected.has(row.id));
    const selectedIds = () => selectedRows().map(row => row.id);
    const canUseSelection = () => Boolean(report && !report.stale && selected.size && selectedRows().length === selected.size);
    function publishSelection(open = false) {
        const ready = !active && canUseSelection();
        document.dispatchEvent(new CustomEvent("simulation-preparation-selection", {
            detail: {
                scope, resolvedEpisodeIds: report?.episodeIds, revision: ready ? report?.revision : undefined,
                selected: ready ? selectedIds() : [], count: selected.size,
                ...(open && ready ? {open: true, run: true} : {}),
            },
        }));
    }
    function updateSelection(invalidateDetails = true) {
        const rows = selectedRows();
        const cardCount = new Set(rows.flatMap(row => row.cardIds)).size;
        const tracked = getProgress();
        const unchanged = Boolean(plan && report && savedSelectionSignature === selectionSignature());
        const estimate = Math.ceil((unchanged ? tracked.remaining : rows.length) / Math.max(1, Number(daily.value) || 1));
        const hidden = rows.filter(row => row.count < Number(minimum.value)).length;
        const unavailable = report ? selected.size - rows.length : 0;
        metricWords.textContent = String(selected.size);
        metricCards.textContent = String(cardCount);
        metricDays.textContent = String(estimate);
        selection.textContent = `${lt("preparationSelected")} ${selected.size}`;
        selectionNotice.hidden = !hidden && !unavailable;
        selectionNotice.textContent = [
            hidden ? lt("preparationSelectedHidden", {count: hidden}) : "",
            unavailable ? lt("preparationSelectedUnavailable", {count: unavailable}) : "",
        ].filter(Boolean).join(" · ");
        removeUnavailable.textContent = lt("preparationRemoveUnavailable");
        removeUnavailable.hidden = unavailable === 0;
        removeUnavailable.disabled = Boolean(active);
        if (unchanged) {
            selection.textContent = `${lt("preparationLearned")} ${tracked.learned}/${tracked.total}` +
                ` · ${lt("preparationRemaining")} ${tracked.remaining}/${tracked.total}`;
        }
        planStatus.textContent = unchanged ? lt("preparationSavedLocally") : "";
        const blocked = Boolean(active) || !canUseSelection();
        preview.disabled = blocked || !scope.episodeIds;
        simulate.disabled = blocked;
        save.disabled = blocked || !scope.episodeIds;
        if (invalidateDetails) hideDetails();
    }
    function render(invalidateDetails = true) {
        sortButtons.forEach(button => {
            const activeSort = button.dataset.preparationSort === sort;
            button.closest("th")?.setAttribute("aria-sort", activeSort ? (sort === "first" ? "ascending" : "descending") : "none");
        });
        body.replaceChildren();
        const rows = visible();
        renderPreparationRows(body, rows, selected, (id, checked) => {
            if (checked) selected.add(id); else selected.delete(id);
            updateSelection();
            publishSelection();
        });
        document.querySelectorAll<HTMLButtonElement>("[data-preparation-select]").forEach(button => {
            const size = button.dataset.preparationSelect === "all" ? rows.length : Number(button.dataset.preparationSelect);
            button.setAttribute("aria-pressed", String(size > 0 && selected.size === size && rows.slice(0, size).every(row => selected.has(row.id))));
        });
        updateSelection(invalidateDetails);
        publishSelection();
    }
    function displayReport(value: Report) {
        report = value;
        const key = scopeKey(scope);
        if (selectionScopeKey !== key) {
            selectionScopeKey = key;
            selected = new Set(plan && scopeKey(plan.scope) === key ? plan.selected : []);
        }
        displayScope(value);
        results.classList.remove("hidden");
        render();
        status.textContent = `${lt("preparationCoverage")} ${value.subtitleEpisodeCount}/${value.episodeCount} · ${lt("preparationSnapshot")} ${value.updatedAt || "?"}`;
        if ((value.analyzedEpisodeCount ?? value.subtitleEpisodeCount) < value.episodeCount || value.incompleteCueCount) status.textContent += ` · ${lt("preparationIncomplete")} (${value.analyzedEpisodeCount ?? value.subtitleEpisodeCount}/${value.episodeCount})`;
        if (value.cached) status.textContent += ` · ${lt("preparationCachedReport")}`;
        if (value.stale) status.textContent += ` · ${lt("preparationStale")}`;
        if (!value.rows.length) status.textContent += ` · ${lt("preparationEmpty")}`;
    }
    function reset() {
        active?.abort(); active = undefined; applying = false; jobProgress.classList.add("hidden"); loadButton.disabled = false; report = undefined; selected.clear(); selectionScopeKey = undefined; results.classList.add("hidden"); status.textContent = "";
        hideDetails(); addonCheck?.abort(); planStatus.textContent = "";
        publishSelection();

        plan = storage().loadPlan();
        const lastRange = storage().loadRange();
        savedScope = lastRange ?? plan?.scope;
        fillEpisodeSelect(start, eligibleEpisodes());
        if (savedScope && !savedScope.episodeIds) {
            start.add(new window.Option(lt("episodeRangeLegacy"), "legacy", true, true), 0);
            start.value = "legacy";
        } else if (savedScope?.episodeIds?.length) {
            start.value = savedScopeUnavailable() ? "" : String(savedScope.episodeIds[0]);
        }
        fillEnd();
        end.value = savedScope?.episodeIds?.length && !savedScopeUnavailable()
            ? String(savedScope.episodeIds[savedScope.episodeIds.length - 1]) : "";
        scope = readScope() ?? {start: 1, count: 0};
        displayScope();
        daily.value = String(plan?.daily ?? 10);
        savedSelectionSignature = plan ? JSON.stringify({scope: plan.scope, selected: [...plan.selected].sort(), daily: plan.daily}) : "";
        if (document.getElementById("toolsTab") && !document.getElementById("toolsTab")?.classList.contains("hidden") && !document.getElementById("tool-panel-preparation")?.classList.contains("hidden")) openPreparation();
    }
    async function run(operation: Exclude<PreparationOperation, "refresh" | "simulate">, previewJobId?: string) {
        const series = currentOpenedSeriesState.value;
        const chosenScope = readScope();
        if (!series || !chosenScope) return;
        if (operation !== "report" &&
            (!chosenScope.episodeIds || scopeKey(chosenScope) !== scopeKey(scope) || active || !canUseSelection())) return;
        if (operation === "apply" && (!previewJobId || previewJobId !== lastPreviewId || detailsMode !== "preview")) return;
        active?.abort(); const controller = new AbortController(); active = controller;
        applying = operation === "apply";
        if (operation !== "apply") hideDetails();
        if (operation === "preview") {
            addonCheck?.abort();
            setAnkiStatus("preparationAddonChecking", "unknown");
        }
        const signal = controller.signal;
        let cachedReport: Report | undefined;
        if (operation === "report") {
            const previous = scopeKey(scope) === scopeKey(chosenScope) ? report : undefined;
            scope = chosenScope;
            cachedReport = storage().loadReport(scope, plan);
            if (previous && cachedReport?.revision === previous.revision) cachedReport = previous;
            if (cachedReport) displayReport({...cachedReport, cached: true});
            else { report = undefined; results.classList.add("hidden"); }
        }
        const payload = {...scopePayload(scope), revision: report?.revision, previewJobId, selected: operation === "report" ? plan?.selected || [] : selectedIds()};
        jobProgress.removeAttribute("value"); jobProgress.max = 1;
        if (!cachedReport) { jobProgress.classList.remove("hidden"); status.textContent = lt("preparingReport"); }
        loadButton.disabled = true;
        preview.disabled = true; simulate.disabled = true; save.disabled = true;
        try {
            if (operation === "report" && cachedReport) {
                const {response, data} = await apiJson<{revision?: string; updatedAt?: string}>(`/library/series/${encodeURIComponent(series.id)}/vocabulary-preparation/revision?${scopeQuery(scope)}`, {signal});
                if (signal.aborted) return;
                if (response.ok && data.revision === cachedReport.revision) {
                    displayReport({...cachedReport, updatedAt: data.updatedAt ?? cachedReport.updatedAt, cached: true});
                    return;
                }
                displayReport({...cachedReport, stale: true, cached: true});
            }
            jobProgress.classList.remove("hidden");
            status.textContent = lt("preparingReport");
            const {job, result} = await runPreparationJob(series.id, operation, payload, signal,
                ({processed, total}) => {
                    if (active !== controller || signal.aborted) return;
                    if (total !== null && total > 0) {
                        jobProgress.max = total;
                        jobProgress.value = Math.max(0, Math.min(processed, total));
                        status.textContent = `${lt("preparingReport")} ${processed}/${total}`;
                    } else {
                        jobProgress.removeAttribute("value");
                        status.textContent = lt("preparingReport");
                    }
                });
            if (signal.aborted || !result) return;
            if (operation === "report") {
                if (!Array.isArray(result.rows)) throw new Error(lt("reportFailed"));
                const nextReport = result as unknown as Report;
                storage().saveReport(scope, plan, nextReport);
                displayReport(nextReport);
            } else {
                if (operation === "preview" && JSON.stringify(payload.selected) !== JSON.stringify(selectedIds())) {
                    status.textContent = "";
                    return;
                }
                updateSelection(false);
                if (operation === "preview") {
                    showDetails("preview");
                    setAnkiStatus(result.available ? "preparationAnkiReady" : "preparationAnkiUnavailable", result.available ? "ready" : "error");
                    if (result.canApply) lastPreviewId = job.id;
                    renderPreview(details, result, closeDetails, () => { void run("apply", job.id); });
                } else if (operation === "apply") {
                    showDetails("apply");
                    renderApply(details, result);
                }
                status.textContent = "";
            }
        } catch (error) {
            if (!signal.aborted) {
                if (operation === "report" && cachedReport && report) report = {...report, stale: true};
                status.textContent = error instanceof Error ? error.message : lt("reportFailed");
                if (operation === "preview") void checkAddon();
                if (operation === "apply") { showDetails("apply"); details.textContent = status.textContent; }
            }
        } finally {
            if (active === controller) {
                active = undefined; applying = false; jobProgress.classList.add("hidden"); loadButton.disabled = false;
                updateSelection(false);
                publishSelection();
            }
        }
    }
    document.addEventListener("coverage-series-changed", reset);
    const preparationVisible = () => !document.getElementById("toolsTab")?.classList.contains("hidden") &&
        !document.getElementById("tool-panel-preparation")?.classList.contains("hidden");
    function openPreparation() {
        if (!active && currentOpenedSeriesState.value) {
            const saved = storage().hasSavedPlanOrRange();
            if (report || saved) void run("report");
        }
    }
    document.addEventListener("preparation-tools-opened", openPreparation);
    function vocabularyChanged(event: Event) {
        if (!report || !currentOpenedSeriesState.value) return;
        report = {...report, stale: true};
        if (applying) {
            // Do not discard verification of a confirmed queue change.
            lastPreviewId = undefined;
            updateSelection(false);
            publishSelection();
            return;
        }
        active?.abort();
        active = undefined;
        updateSelection();
        publishSelection();
        jobProgress.classList.add("hidden");
        loadButton.disabled = false;
        status.textContent = lt("preparationStale");
        if (event.type === "library-known-basic-added" || preparationVisible()) void run("report");
    }
    document.addEventListener("library-known-basic-added", vocabularyChanged);
    document.addEventListener("vocabulary-synced", vocabularyChanged);
    function invalidateScope() {
        savedScope = undefined;
        start.querySelector('option[value="legacy"]')?.remove();
        fillEnd();
        displayScope();
        active?.abort();
        active = undefined;
        applying = false;
        jobProgress.classList.add("hidden");
        status.textContent = "";
        report = undefined;
        publishSelection();
        results.classList.add("hidden");
        hideDetails();
        loadButton.disabled = false;
    }
    start.addEventListener("change", invalidateScope);
    end.addEventListener("change", invalidateScope);
    loadButton.addEventListener("click", () => void run("report"));
    preview.addEventListener("click", () => void run("preview"));
    simulate.addEventListener("click", () => {
        if (active || !canUseSelection()) return;
        publishSelection(true);
        document.querySelector<HTMLButtonElement>('[data-tool="simulation"]')?.click();
    });
    sortButtons.forEach(button => button.addEventListener("click", () => {
        sort = button.dataset.preparationSort || "frequency";
        render();
    }));
    minimum.addEventListener("change", () => render(false));
    removeUnavailable.addEventListener("click", () => {
        if (!report || active) return;
        selected = new Set(selectedIds());
        render();
        (body.querySelector<HTMLInputElement>("input:checked") || loadButton).focus();
    });
    daily.addEventListener("input", () => updateSelection(false));
    detailsClose.addEventListener("click", closeDetails);
    document.querySelectorAll<HTMLButtonElement>("[data-preparation-select]").forEach(button => button.addEventListener("click", () => {
        const rows = visible();
        const count = button.dataset.preparationSelect === "all" ? rows.length : Number(button.dataset.preparationSelect);
        selected = new Set(rows.slice(0, count).map(row => row.id)); render();
    }));
    function selectCustom() {
        if (!customCount.reportValidity()) return;
        selected = new Set(visible().slice(0, Number(customCount.value)).map(row => row.id));
        render();
    }
    byId<HTMLButtonElement>("preparationCustomSelect").addEventListener("click", selectCustom);
    customCount.addEventListener("keydown", event => {
        if (event.key === "Enter") { event.preventDefault(); selectCustom(); }
    });
    save.addEventListener("click", () => {
        if (active || !canUseSelection() || !daily.reportValidity() || !scope.episodeIds) return;
        plan = {scope, selected: selectedIds(), daily: Number(daily.value)};
        try {
            storage().savePlan(plan);
            savedSelectionSignature = selectionSignature();
            updateSelection(false);
            status.textContent = lt("preparationSavedLocally");
        }
        catch (error) { status.textContent = String(error); }
    });
}
