import { bindVocabularySync } from "./vocabulary-sync.js";
import { preparationStorage } from "./vocabulary-preparation-storage.js";
import { runPreparationJob, type PreparationOperation } from "./vocabulary-preparation-api.js";
import { lt } from "./library-i18n.js";
import { currentOpenedSeriesState } from "./library-state.js";
import { apiJson } from "../core/api.js";

import type { Report, Scope, SavedPlan } from "./vocabulary-preparation-model.js";
import { visibleRows, planProgress } from "./vocabulary-preparation-model.js";
import { renderPreparationRows, renderSimulation, renderPreview, renderApply } from "./vocabulary-preparation-view.js";
import { bindLibraryKnownBasicSelection } from "./known-basic-selection.js";

export function bindVocabularyPreparation() {
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const status = byId("preparationStatus");
    if (!status) return;
    const jobProgress = byId<HTMLProgressElement>("preparationJobProgress");
    const results = byId("preparationResults"), body = byId("preparationRows"), details = byId("preparationDetails");
    bindLibraryKnownBasicSelection(body);
    const start = byId<HTMLInputElement>("preparationStart"), end = byId<HTMLInputElement>("preparationEnd");
    const minimum = byId<HTMLInputElement>("preparationMinimum");
    const loadButton = byId<HTMLButtonElement>("preparationLoad"), preview = byId<HTMLButtonElement>("preparationPreview");
    const sync = bindVocabularySync({
        refreshPreparation: () => run("refresh"),
        reloadPreparation: async (visible) => {
            if (report || visible) await run("report");
        },
    });
    const performanceLink = document.createElement("a");
    performanceLink.href = "/library/vocabulary-preparation/performance";
    performanceLink.textContent = "Performance log";
    performanceLink.target = "_blank";
    performanceLink.rel = "noopener";
    loadButton.insertAdjacentElement("afterend", performanceLink);
    const simulate = byId<HTMLButtonElement>("preparationSimulate"), selection = byId("preparationSelection");
    const save = byId<HTMLButtonElement>("preparationSave"), daily = byId<HTMLInputElement>("preparationDaily");
    const metricWords = byId("preparationMetricWords"), metricCards = byId("preparationMetricCards"), metricDays = byId("preparationMetricDays");
    const customCount = byId<HTMLInputElement>("preparationCustomCount");
    const planStatus = byId("preparationPlanStatus"), ankiStatus = byId("preparationAnkiStatus");
    const detailsPanel = byId("preparationDetailsPanel"), detailsTitle = byId("preparationDetailsTitle");
    const detailsClose = byId<HTMLButtonElement>("preparationDetailsClose");
    let report: Report | undefined, active: AbortController | undefined, plan: SavedPlan | undefined;
    let selected = new Set<string>();
    let sort = "frequency";
    const sortButtons = document.querySelectorAll<HTMLButtonElement>("[data-preparation-sort]");
    function readScope(): Scope {
        return {start: Number(start.value), count: end.value ? Number(end.value) - Number(start.value) + 1 : 0};
    }
    let scope: Scope = {start: 1, count: 0};
    let detailsMode: "simulate" | "preview" | "apply" | undefined;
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
    function showDetails(mode: "simulate" | "preview" | "apply") {
        detailsMode = mode;
        detailsTitle.textContent = lt(mode === "simulate" ? "preparationSimulate" : mode === "apply" ? "preparationResult" : "preparationPreview");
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
    const selectedRows = () => visible().filter(row => selected.has(row.id));
    function publishSelection() {
        document.dispatchEvent(new CustomEvent("simulation-preparation-selection", {
            detail: {scope, revision: report?.revision, selected: selectedRows().map(row => row.id), count: selectedRows().length},
        }));
    }
    function updateSelection(invalidateDetails = true) {
        const rows = selectedRows();
        const cardCount = new Set(rows.flatMap(row => row.cardIds)).size;
        const tracked = getProgress();
        const unchanged = Boolean(plan && report && savedSelectionSignature === selectionSignature());
        const estimate = Math.ceil((unchanged ? tracked.remaining : rows.length) / Math.max(1, Number(daily.value) || 1));
        metricWords.textContent = String(rows.length);
        metricCards.textContent = String(cardCount);
        metricDays.textContent = String(estimate);
        selection.textContent = `${lt("preparationSelected")} ${rows.length}`;
        if (plan && report) {
            selection.textContent = `${lt("preparationLearned")} ${tracked.learned}/${tracked.total}` +
                ` · ${lt("preparationRemaining")} ${tracked.remaining}/${tracked.total}`;
        }
        planStatus.textContent = unchanged ? lt("preparationSavedLocally") : "";
        preview.disabled = Boolean(active) || !rows.length || Boolean(report?.stale);
        simulate.disabled = Boolean(active) || !rows.length;
        save.disabled = Boolean(active) || !rows.length;
        if (invalidateDetails) hideDetails();
    }
    function render() {
        sortButtons.forEach(button => {
            const activeSort = button.dataset.preparationSort === sort;
            button.closest("th")?.setAttribute("aria-sort", activeSort ? (sort === "first" ? "ascending" : "descending") : "none");
        });
        body.replaceChildren();
        const rows = visible();
        const visibleIds = new Set(rows.map(row => row.id));
        selected = new Set([...selected].filter(id => visibleIds.has(id)));
        renderPreparationRows(body, rows, selected, (id, checked) => {
            if (checked) selected.add(id); else selected.delete(id);
            updateSelection();
            publishSelection();
        });
        document.querySelectorAll<HTMLButtonElement>("[data-preparation-select]").forEach(button => {
            const size = button.dataset.preparationSelect === "all" ? rows.length : Number(button.dataset.preparationSelect);
            button.setAttribute("aria-pressed", String(size > 0 && selected.size === size && rows.slice(0, size).every(row => selected.has(row.id))));
        });
        updateSelection();
        publishSelection();
    }
    function displayReport(value: Report, restoreSelection: boolean) {
        report = value;
        if (restoreSelection) selected = new Set(plan?.scope.start === scope.start && plan?.scope.count === scope.count ? plan.selected : []);
        results.classList.remove("hidden");
        render();
        status.textContent = `${lt("preparationCoverage")} ${value.subtitleEpisodeCount}/${value.episodeCount} · ${lt("preparationSnapshot")} ${value.updatedAt || "?"}`;
        if ((value.analyzedEpisodeCount ?? value.subtitleEpisodeCount) < value.episodeCount || value.incompleteCueCount) status.textContent += ` · ${lt("preparationIncomplete")} (${value.analyzedEpisodeCount ?? value.subtitleEpisodeCount}/${value.episodeCount})`;
        if (value.cached) status.textContent += ` · ${lt("preparationCachedReport")}`;
        if (value.stale) status.textContent += ` · ${lt("preparationStale")}`;
        if (!value.rows.length) status.textContent += ` · ${lt("preparationEmpty")}`;
    }
    function reset() {
        active?.abort(); active = undefined; jobProgress.classList.add("hidden"); loadButton.disabled = false; sync.setBusy(false); report = undefined; selected.clear(); results.classList.add("hidden"); status.textContent = "";
        hideDetails(); addonCheck?.abort(); planStatus.textContent = "";
        publishSelection();

        plan = storage().loadPlan();
        const lastRange = storage().loadRange();
        scope = lastRange ?? plan?.scope ?? {start: 1, count: 0};
        start.value = String(scope.start);
        end.min = start.value;
        end.value = scope.count ? String(scope.start + scope.count - 1) : "";
        const series = currentOpenedSeriesState.value;
        const totalEpisodes = series?.totalEpisodes || series?.episodesCount;
        if (totalEpisodes) delete end.dataset.i18nPlaceholder;
        else end.dataset.i18nPlaceholder = "preparationAll";
        end.placeholder = String(totalEpisodes || lt("preparationAll"));
        daily.value = String(plan?.daily ?? 10);
        savedSelectionSignature = plan ? JSON.stringify({scope: plan.scope, selected: [...plan.selected].sort(), daily: plan.daily}) : "";
        if (document.getElementById("toolsTab") && !document.getElementById("toolsTab")?.classList.contains("hidden") && !document.getElementById("tool-panel-preparation")?.classList.contains("hidden")) openPreparation();
    }
    async function run(operation: PreparationOperation, previewJobId?: string) {
        const series = currentOpenedSeriesState.value;
        end.min = start.value;
        if (!series || !start.reportValidity() || !end.reportValidity()) return;
        if (operation === "refresh") sync.start();
        if (operation === "apply" && (!previewJobId || previewJobId !== lastPreviewId || detailsMode !== "preview" || active || !report || report.stale || !selectedRows().length)) return;
        active?.abort(); const controller = new AbortController(); active = controller;
        if (operation === "report" || operation === "refresh" || operation === "preview") hideDetails();
        if (operation === "preview") addonCheck?.abort();
        const signal = controller.signal;
        let cachedReport: Report | undefined;
        if (operation === "report" || operation === "refresh") {
            const nextScope = readScope();
            const sameScope = scope.start === nextScope.start && scope.count === nextScope.count;
            const previous = sameScope ? report : undefined;
            scope = nextScope;
            if (operation === "report" || previous) {
                cachedReport = storage().loadReport(scope, plan);
                if (previous && cachedReport?.revision === previous.revision) cachedReport = previous;
            }
            if (cachedReport) displayReport({...cachedReport, cached: true}, !previous);
            else { report = undefined; results.classList.add("hidden"); }
            hideDetails();
        }
        const payload = {...scope, revision: report?.revision, previewJobId, selected: operation === "report" || operation === "refresh" ? plan?.selected || [] : selectedRows().map(row => row.id)};
        jobProgress.removeAttribute("value"); jobProgress.max = 1;
        if (!cachedReport) { jobProgress.classList.remove("hidden"); status.textContent = lt("preparingReport"); }
        loadButton.disabled = true; sync.setBusy(true);
        preview.disabled = true; simulate.disabled = true; save.disabled = true;
        try {
            if (operation === "report" && cachedReport) {
                const {response, data} = await apiJson<{revision?: string; updatedAt?: string}>(`/library/series/${encodeURIComponent(series.id)}/vocabulary-preparation/revision?start=${scope.start}&count=${scope.count}`, {signal});
                if (signal.aborted) return;
                if (response.ok && data.revision === cachedReport.revision) {
                    displayReport({...cachedReport, updatedAt: data.updatedAt ?? cachedReport.updatedAt, cached: true}, false);
                    return;
                }
                displayReport({...cachedReport, stale: true, cached: true}, false);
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
            if (operation === "report" || operation === "refresh") {
                if (!Array.isArray(result.rows)) throw new Error(lt("reportFailed"));
                const nextReport = result as unknown as Report;
                storage().saveReport(scope, plan, nextReport);
                displayReport(nextReport, !cachedReport);
                if (operation === "refresh") {
                    void checkAddon();
                    sync.complete(nextReport.updatedAt);
                }
            } else {
                if (operation !== "apply" && JSON.stringify(payload.selected) !== JSON.stringify(selectedRows().map(row => row.id))) {
                    status.textContent = "";
                    return;
                }
                updateSelection(false);
                if (operation === "simulate") {
                    showDetails("simulate");
                    renderSimulation(details, result);
                } else if (operation === "preview") {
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
                if (operation === "refresh") sync.fail(status.textContent);
                if (operation === "preview" || operation === "refresh") void checkAddon();
                if (operation === "apply") { showDetails("apply"); details.textContent = status.textContent; }
            }
        } finally {
            if (active === controller) {
                active = undefined; jobProgress.classList.add("hidden"); loadButton.disabled = false; sync.setBusy(false);
                preview.disabled = !selectedRows().length || Boolean(report?.stale); simulate.disabled = !selectedRows().length; save.disabled = !selectedRows().length;
            }
        }
    }
    document.addEventListener("coverage-series-changed", reset);
    function openPreparation() {
        void checkAddon();
        if (!active && currentOpenedSeriesState.value) {
            const saved = storage().hasSavedPlanOrRange();
            if (report || saved) void run("report");
        }
    }
    document.addEventListener("preparation-tools-opened", openPreparation);
    document.addEventListener("library-known-basic-added", () => {
        if (!report || !currentOpenedSeriesState.value) return;
        report = {...report, stale: true};
        hideDetails();
        preview.disabled = true;
        status.textContent = lt("preparationStale");
        active?.abort();
        active = undefined;
        void run("report");
    });
    function invalidateScope() {
        end.min = start.value;
        active?.abort();
        active = undefined;
        jobProgress.classList.add("hidden");
        status.textContent = "";
        report = undefined;
        publishSelection();
        results.classList.add("hidden");
        hideDetails();
        loadButton.disabled = false;
        sync.setBusy(false);
    }
    start.addEventListener("change", invalidateScope);
    end.addEventListener("change", invalidateScope);
    loadButton.addEventListener("click", () => void run("report"));
    preview.addEventListener("click", () => void run("preview"));
    simulate.addEventListener("click", () => {
        if (!report || !selectedRows().length) return;
        document.dispatchEvent(new CustomEvent("simulation-preparation-selection", {
            detail: {scope, revision: report.revision, selected: selectedRows().map(row => row.id), count: selectedRows().length, open: true},
        }));
        document.querySelector<HTMLButtonElement>('[data-tool="simulation"]')?.click();
    });
    sortButtons.forEach(button => button.addEventListener("click", () => {
        sort = button.dataset.preparationSort || "frequency";
        render();
    }));
    minimum.addEventListener("change", render);
    daily.addEventListener("input", () => updateSelection());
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
        if (!daily.reportValidity()) return;
        plan = {scope, selected: selectedRows().map(row => row.id), daily: Number(daily.value)};
        try {
            storage().savePlan(plan);
            savedSelectionSignature = selectionSignature();
            updateSelection(false);
            status.textContent = lt("preparationSavedLocally");
        }
        catch (error) { status.textContent = String(error); }
    });
}
