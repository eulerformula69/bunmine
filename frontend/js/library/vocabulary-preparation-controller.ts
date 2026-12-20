import { lt } from "./library-i18n.js";
import { libraryStartJob } from "./library-api.js";
import { pollLibraryJob } from "./job-polling.js";
import { currentOpenedSeriesState } from "./library-state.js";
import { LibraryJobData } from "./library-types.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";

type Row = { id: string; word: string; reading: string; deck: string; count: number; episodes: number[];
    firstEpisode: string; firstEpisodeId: number; firstStart: number; firstOrder: number; example: string; cardIds: number[] };
type Report = { cached?: boolean; rows: Row[]; revision: string; episodeCount: number; subtitleEpisodeCount: number; analyzedEpisodeCount?: number; incompleteCueCount?: number; stale: boolean; planStatuses?: Record<string, string>; updatedAt: string | null };
type Scope = { start: number; count: number };
type Totals = { known: number; total: number; bins: number[] };
type SavedPlan = { scope: Scope; selected: string[]; daily: number };

export function bindVocabularyPreparation() {
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const status = byId("preparationStatus");
    if (!status) return;
    const jobProgress = byId<HTMLProgressElement>("preparationJobProgress");
    const results = byId("preparationResults"), body = byId("preparationRows"), details = byId("preparationDetails");
    const start = byId<HTMLInputElement>("preparationStart"), end = byId<HTMLInputElement>("preparationEnd");
    const minimum = byId<HTMLInputElement>("preparationMinimum");
    const loadButton = byId<HTMLButtonElement>("preparationLoad"), preview = byId<HTMLButtonElement>("preparationPreview");
    const refresh = byId<HTMLButtonElement>("preparationRefresh");
    const simulate = byId<HTMLButtonElement>("preparationSimulate"), selection = byId("preparationSelection");
    const save = byId<HTMLButtonElement>("preparationSave"), daily = byId<HTMLInputElement>("preparationDaily");
    const metricWords = byId("preparationMetricWords"), metricCards = byId("preparationMetricCards"), metricDays = byId("preparationMetricDays");
    const progress = byId<HTMLProgressElement>("preparationProgress"), progressText = byId("preparationProgressText");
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
    function showDetails(mode: "simulate" | "preview" | "apply") {
        detailsMode = mode;
        detailsTitle.textContent = lt(mode === "simulate" ? "preparationSimulate" : mode === "apply" ? "preparationReposition" : "preparationPreview");
        details.replaceChildren();
        detailsPanel.classList.remove("hidden");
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
    function getProgress() {
        if (!plan || !report) return {total: 0, learned: 0, remaining: 0};
        const snapshot = report;
        const statuses = plan.selected.map(id => snapshot.planStatuses?.[id] || (snapshot.rows.some(row => row.id === id) ? "new" : "unknown"));
        return {
            total: statuses.length,
            learned: statuses.filter(value => ["young", "mature", "known_basic"].includes(value)).length,
            remaining: statuses.filter(value => value === "new").length,
        };
    }
    const rangeKey = () => `bunmine.preparation.range.${currentOpenedSeriesState.value?.id}`;
    const planKey = () => `bunmine.preparation.plan.${currentOpenedSeriesState.value?.id}`;
    const reportKey = () => `bunmine.preparation.report.v1.${currentOpenedSeriesState.value?.id}.${scope.start}.${scope.count}`;
    const planIds = () => JSON.stringify([...(plan?.selected || [])].sort());
    const visible = () => (report?.rows || []).filter(row => row.count >= Number(minimum.value)).sort((a, b) => {
        if (sort === "episodes") return b.episodes.length - a.episodes.length || b.count - a.count;
        if (sort === "first") return a.firstOrder - b.firstOrder || a.firstStart - b.firstStart;
        return b.count - a.count || b.episodes.length - a.episodes.length;
    });
    const selectedRows = () => visible().filter(row => selected.has(row.id));
    function updateSelection(invalidateDetails = true) {
        const rows = selectedRows();
        const cardCount = new Set(rows.flatMap(row => row.cardIds)).size;
        const tracked = getProgress();
        const unchanged = Boolean(plan && report && savedSelectionSignature === selectionSignature());
        const estimate = Math.ceil((unchanged ? tracked.remaining : rows.length) / Math.max(1, Number(daily.value) || 1));
        metricWords.textContent = String(rows.length);
        metricCards.textContent = String(cardCount);
        metricDays.textContent = String(estimate);
        progress.max = Math.max(1, tracked.total);
        progress.value = tracked.learned;
        progressText.textContent = `${tracked.learned} / ${tracked.total}`;
        selection.textContent = `${lt("preparationSelected")} ${rows.length}`;
        if (plan && report) {
            selection.textContent += ` · ${lt("preparationRemaining")} ${tracked.remaining}/${tracked.total}`;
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
        for (const row of rows) {
            const tr = document.createElement("tr");
            const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = selected.has(row.id);
            checkbox.setAttribute("aria-label", row.word);
            checkbox.addEventListener("change", () => { if (checkbox.checked) selected.add(row.id); else selected.delete(row.id); updateSelection(); });
            const first = tr.insertCell(); first.append(checkbox);
            const word = tr.insertCell();
            const spelling = document.createElement("span"); spelling.className = "preparation-word"; spelling.textContent = row.word; word.append(spelling);
            if (row.reading) {
                const reading = document.createElement("small"); reading.className = "preparation-reading"; reading.textContent = row.reading; word.append(reading);
            }
            if (row.example) {
                const example = document.createElement("details"), label = document.createElement("summary");
                example.className = "preparation-example";
                label.textContent = lt("preparationExample");
                tr.classList.add("preparation-expandable");
                const exampleText = document.createElement("div"); exampleText.className = "preparation-example-text"; exampleText.textContent = row.example;
                example.append(label, exampleText); word.append(example);
                tr.addEventListener("click", event => {
                    if (!(event.target as HTMLElement).closest("input, details, button, a")) example.open = !example.open;
                });
            }
            const deckCell = tr.insertCell(), deck = document.createElement("span");
            deck.className = "preparation-deck"; deck.textContent = row.deck.split("::").pop() || row.deck; deck.title = row.deck;
            deckCell.append(deck);
            for (const value of [row.count, row.episodes.length, row.firstEpisode]) tr.insertCell().textContent = String(value);
            body.append(tr);
        }
        document.querySelectorAll<HTMLButtonElement>("[data-preparation-select]").forEach(button => {
            const size = Number(button.dataset.preparationSelect);
            button.setAttribute("aria-pressed", String(size > 0 && selected.size === size && rows.slice(0, size).every(row => selected.has(row.id))));
        });
        updateSelection();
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
        active?.abort(); active = undefined; jobProgress.classList.add("hidden"); loadButton.disabled = false; refresh.disabled = false; report = undefined; selected.clear(); results.classList.add("hidden"); status.textContent = "";
        hideDetails(); addonCheck?.abort(); planStatus.textContent = "";

        plan = undefined;
        try { plan = JSON.parse(localStorage.getItem(planKey()) || "null") || undefined; } catch { /* storage unavailable */ }
        let lastRange: Scope | undefined;
        try { lastRange = JSON.parse(localStorage.getItem(rangeKey()) || "null") || undefined; } catch { /* optional storage */ }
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
    async function run(operation: string, previewJobId?: string) {
        const series = currentOpenedSeriesState.value;
        end.min = start.value;
        if (!series || !start.reportValidity() || !end.reportValidity()) return;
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
            if (operation === "report") {
                try {
                    const saved = JSON.parse(localStorage.getItem(reportKey()) || "null");
                    if (saved?.planIds === planIds() && Array.isArray(saved.report?.rows) && typeof saved.report.revision === "string") cachedReport = saved.report;
                } catch { /* Optional storage. */ }
                if (previous && cachedReport?.revision === previous.revision) cachedReport = previous;
            }
            if (cachedReport) displayReport({...cachedReport, cached: true}, !previous);
            else { report = undefined; results.classList.add("hidden"); }
            hideDetails();
        }
        const payload = {...scope, revision: report?.revision, previewJobId, selected: operation === "report" || operation === "refresh" ? plan?.selected || [] : selectedRows().map(row => row.id)};
        jobProgress.removeAttribute("value"); jobProgress.max = 1;
        if (!cachedReport) { jobProgress.classList.remove("hidden"); status.textContent = lt("preparingReport"); }
        loadButton.disabled = true; refresh.disabled = true;
        preview.disabled = true; simulate.disabled = true; save.disabled = true;
        try {
            if (operation === "report" && cachedReport) {
                const {response, data} = await apiJson<{revision?: string}>(`/library/series/${encodeURIComponent(series.id)}/vocabulary-preparation/revision?start=${scope.start}&count=${scope.count}`, {signal});
                if (signal.aborted) return;
                if (response.ok && data.revision === cachedReport.revision) {
                    displayReport({...cachedReport, cached: true}, false);
                    return;
                }
                displayReport({...cachedReport, stale: true, cached: true}, false);
            }
            jobProgress.classList.remove("hidden");
            status.textContent = lt("preparingReport");
            const {response, data} = await libraryStartJob(`/library/series/${encodeURIComponent(series.id)}/vocabulary-preparation/${operation}`, {
                method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload), signal,
            });
            const job = data.job as LibraryJobData["job"];
            if (!response.ok || !job?.id) throw new Error(getApiErrorMessage(data, lt("reportFailed")));
            const result = await pollLibraryJob(job.id, {failureMessage: lt("reportFailed"), signal,
                onProgress: ({processed, total}) => {
                    if (active !== controller || signal.aborted) return;
                    if (total !== null && total > 0) {
                        jobProgress.max = total;
                        jobProgress.value = Math.max(0, Math.min(processed, total));
                        status.textContent = `${lt("preparingReport")} ${processed}/${total}`;
                    } else {
                        jobProgress.removeAttribute("value");
                        status.textContent = lt("preparingReport");
                    }
                },
            });
            if (signal.aborted || !result) return;
            if (operation === "report" || operation === "refresh") {
                if (!Array.isArray(result.rows)) throw new Error(lt("reportFailed"));
                const nextReport = result as unknown as Report;
                try { localStorage.setItem(rangeKey(), JSON.stringify(scope)); } catch { /* optional storage */ }
                try { localStorage.setItem(reportKey(), JSON.stringify({report: nextReport, planIds: planIds()})); } catch { /* optional storage */ }
                displayReport(nextReport, !cachedReport);
                if (operation === "refresh") void checkAddon();
            } else {
                if (operation !== "apply" && JSON.stringify(payload.selected) !== JSON.stringify(selectedRows().map(row => row.id))) {
                    status.textContent = "";
                    return;
                }
                updateSelection(false);
                if (operation === "simulate") {
                    showDetails("simulate");
                    const before = result.before as Totals, after = result.after as Totals;
                    const pct = (value: Totals) => value.total ? `${(100 * value.known / value.total).toFixed(1)}%` : "?";
                    const heading = document.createElement("p"); heading.textContent = `${lt("preparationSimulation")} ${pct(before)} → ${pct(after)}`;
                    details.append(heading);
                    const list = document.createElement("ul");
                    before.bins.forEach((value, index) => {const li = document.createElement("li"); li.textContent = `i+${index}${index === 5 ? "+" : ""}: ${value} → ${after.bins[index]}`; list.append(li);});
                    details.append(list, document.createTextNode(lt("preparationComprehension")));
                } else if (operation === "preview") {
                    showDetails("preview");
                    const cards = result.cards as {word: string; deck: string; due: number; targetDue?: number}[];
                    setAnkiStatus(result.available ? "preparationAnkiReady" : "preparationAnkiUnavailable", result.available ? "ready" : "error");
                    const summary = document.createElement("p"); summary.textContent = `${lt("preparationActualCards")} ${cards.length} · ${lt("preparationSkipped")} ${(result.skipped as string[]).length}`;
                    const list = document.createElement("ol"); list.className = "preparation-preview-list";
                    for (const card of cards) {
                        const li = document.createElement("li");
                        li.textContent = `${card.word} · ${card.deck} · #${card.due}${card.targetDue === undefined ? "" : ` → #${card.targetDue}`}`;
                        list.append(li);
                    }
                    details.append(summary, list);
                    const queuePlan = result.queuePlan as {overlapCount: number; otherDeckOverlapCount: number; alreadyPositioned: boolean} | null;
                    if (queuePlan) {
                        const policy = document.createElement("p"); policy.textContent = lt("preparationQueuePolicy");
                        const overlap = document.createElement("p"); overlap.textContent = lt("preparationQueueOverlap", {same: queuePlan.overlapCount, other: queuePlan.otherDeckOverlapCount});
                        details.append(policy, overlap);
                        if (queuePlan.alreadyPositioned) details.append(document.createTextNode(lt("preparationAlreadyPositioned")));
                    }
                    if (result.reason) {
                        const reason = document.createElement("p"); reason.className = "preparation-preview-meta"; reason.textContent = String(result.reason); details.append(reason);
                    }
                    const actions = document.createElement("div"); actions.className = "preparation-preview-actions";
                    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "button secondary"; cancel.textContent = lt("cancel");
                    cancel.addEventListener("click", hideDetails); actions.append(cancel);
                    if (result.canApply) {
                        lastPreviewId = job.id;
                        const confirm = document.createElement("button"); confirm.type = "button"; confirm.className = "button primary";
                        confirm.textContent = lt("preparationConfirmReposition");
                        confirm.addEventListener("click", () => { confirm.disabled = true; void run("apply", job.id); });
                        actions.append(confirm);
                    }
                    details.append(actions);
                } else if (operation === "apply") {
                    showDetails("apply");
                    const cards = result.cards as {word: string; deck: string; targetDue: number; actualDue: number | null; verified: boolean}[];
                    const summary = document.createElement("p");
                    summary.textContent = lt(result.status === "applied" ? "preparationRepositionApplied" : "preparationRepositionUncertain", {verified: result.verified ?? 0, total: cards.length});
                    const list = document.createElement("ol");
                    for (const card of cards) {
                        const li = document.createElement("li");
                        li.textContent = `${card.verified ? "✓" : "?"} ${card.word} · ${card.deck} · #${card.actualDue ?? "?"}`;
                        list.append(li);
                    }
                    details.append(summary, list);
                    if (result.errorDetail) details.append(document.createTextNode(String(result.errorDetail)));
                }
                status.textContent = "";
            }
        } catch (error) {
            if (!signal.aborted) {
                if (operation === "report" && cachedReport && report) report = {...report, stale: true};
                status.textContent = error instanceof Error ? error.message : lt("reportFailed");
                if (operation === "preview" || operation === "refresh") void checkAddon();
                if (operation === "apply") { showDetails("apply"); details.textContent = status.textContent; }
            }
        } finally {
            if (active === controller) {
                active = undefined; jobProgress.classList.add("hidden"); loadButton.disabled = false; refresh.disabled = false;
                preview.disabled = !selectedRows().length || Boolean(report?.stale); simulate.disabled = !selectedRows().length; save.disabled = !selectedRows().length;
            }
        }
    }
    document.addEventListener("coverage-series-changed", reset);
    function openPreparation() {
        void checkAddon();
        if (!active && currentOpenedSeriesState.value) {
            let saved = false;
            try { saved = Boolean(localStorage.getItem(rangeKey()) || localStorage.getItem(planKey())); } catch { /* optional storage */ }
            if (report || saved) void run("report");
        }
    }
    document.addEventListener("preparation-tools-opened", openPreparation);
    function invalidateScope() {
        end.min = start.value;
        active?.abort();
        active = undefined;
        jobProgress.classList.add("hidden");
        status.textContent = "";
        report = undefined;
        results.classList.add("hidden");
        hideDetails();
        loadButton.disabled = false;
        refresh.disabled = false;
    }
    start.addEventListener("change", invalidateScope);
    end.addEventListener("change", invalidateScope);
    loadButton.addEventListener("click", () => void run("report"));
    refresh.addEventListener("click", () => void run("refresh"));
    preview.addEventListener("click", () => void run("preview"));
    simulate.addEventListener("click", () => void run("simulate"));
    sortButtons.forEach(button => button.addEventListener("click", () => {
        sort = button.dataset.preparationSort || "frequency";
        render();
    }));
    minimum.addEventListener("change", render);
    daily.addEventListener("input", () => updateSelection());
    detailsClose.addEventListener("click", hideDetails);
    document.querySelectorAll<HTMLButtonElement>("[data-preparation-select]").forEach(button => button.addEventListener("click", () => {
        selected = new Set(visible().slice(0, Number(button.dataset.preparationSelect)).map(row => row.id)); render();
    }));
    save.addEventListener("click", () => {
        if (!daily.reportValidity()) return;
        plan = {scope, selected: selectedRows().map(row => row.id), daily: Number(daily.value)};
        try {
            localStorage.setItem(planKey(), JSON.stringify(plan));
            savedSelectionSignature = selectionSignature();
            updateSelection(false);
            status.textContent = lt("preparationSavedLocally");
        }
        catch (error) { status.textContent = String(error); }
    });
}
