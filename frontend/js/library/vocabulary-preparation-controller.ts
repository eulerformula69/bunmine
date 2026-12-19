import { lt } from "./library-i18n.js";
import { libraryStartJob } from "./library-api.js";
import { pollLibraryJob } from "./job-polling.js";
import { currentOpenedSeriesState } from "./library-state.js";
import { LibraryJobData } from "./library-types.js";
import { getApiErrorMessage } from "../core/api.js";

type Row = { id: string; word: string; reading: string; deck: string; count: number; episodes: number[];
    firstEpisode: string; firstEpisodeId: number; firstStart: number; firstOrder: number; example: string; cardIds: number[] };
type Report = { rows: Row[]; revision: string; episodeCount: number; subtitleEpisodeCount: number; analyzedEpisodeCount?: number; incompleteCueCount?: number; stale: boolean; planStatuses?: Record<string, string>; updatedAt: string | null };
type Scope = { start: number; count: number };
type Totals = { known: number; total: number; bins: number[] };
type SavedPlan = { scope: Scope; selected: string[]; daily: number };

export function bindVocabularyPreparation() {
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const status = byId("preparationStatus");
    if (!status) return;
    const results = byId("preparationResults"), body = byId("preparationRows"), details = byId("preparationDetails");
    const start = byId<HTMLInputElement>("preparationStart"), count = byId<HTMLInputElement>("preparationCount");
    const sort = byId<HTMLSelectElement>("preparationSort"), minimum = byId<HTMLInputElement>("preparationMinimum");
    const loadButton = byId<HTMLButtonElement>("preparationLoad"), preview = byId<HTMLButtonElement>("preparationPreview");
    const refresh = byId<HTMLButtonElement>("preparationRefresh");
    const simulate = byId<HTMLButtonElement>("preparationSimulate"), selection = byId("preparationSelection");
    const save = byId<HTMLButtonElement>("preparationSave"), daily = byId<HTMLInputElement>("preparationDaily");
    let report: Report | undefined, active: AbortController | undefined, plan: SavedPlan | undefined;
    let selected = new Set<string>();
    let scope: Scope = {start: 1, count: 0};
    const planKey = () => `bunmine.preparation.plan.${currentOpenedSeriesState.value?.id}`;
    const visible = () => (report?.rows || []).filter(row => row.count >= Number(minimum.value)).sort((a, b) => {
        if (sort.value === "episodes") return b.episodes.length - a.episodes.length || b.count - a.count;
        if (sort.value === "first") return a.firstOrder - b.firstOrder || a.firstStart - b.firstStart;
        return b.count - a.count || b.episodes.length - a.episodes.length;
    });
    const selectedRows = () => visible().filter(row => selected.has(row.id));
    function updateSelection() {
        const rows = selectedRows();
        const cardCount = new Set(rows.flatMap(row => row.cardIds)).size;
        selection.textContent = `${lt("preparationSelected")} ${rows.length} · ${lt("preparationCachedCards")} ${cardCount}`;
        if (plan && report) {
            const statuses = plan.selected.map(id => report?.planStatuses?.[id] || (report?.rows.some(row => row.id === id) ? "new" : "unknown"));
            const remaining = statuses.filter(value => value === "new").length;
            const learned = statuses.filter(value => ["young", "mature", "known_basic"].includes(value)).length;
            selection.textContent += ` · ${lt("preparationRemaining")} ${remaining}/${plan.selected.length} · ${lt("preparationLearned")} ${learned}/${plan.selected.length} · ${lt("preparationDays")} ${Math.ceil(remaining / plan.daily)}`;
        }
        preview.disabled = Boolean(active) || !rows.length || Boolean(report?.stale);
        simulate.disabled = Boolean(active) || !rows.length;
        save.disabled = Boolean(active) || !rows.length;
        details.replaceChildren();
    }
    function render() {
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
            const word = tr.insertCell(); word.textContent = row.word;
            const reading = document.createElement("small"); reading.textContent = row.reading; word.append(reading);
            const example = document.createElement("details"), label = document.createElement("summary");
            label.textContent = lt("preparationExample"); example.append(label, document.createTextNode(row.example)); word.append(example);
            for (const value of [row.deck, row.count, row.episodes.length, row.firstEpisode]) tr.insertCell().textContent = String(value);
            body.append(tr);
        }
        updateSelection();
    }
    function reset() {
        active?.abort(); active = undefined; loadButton.disabled = false; refresh.disabled = false; report = undefined; selected.clear(); results.classList.add("hidden"); status.textContent = "";
        plan = undefined;
        try { plan = JSON.parse(localStorage.getItem(planKey()) || "null") || undefined; } catch { /* storage unavailable */ }
        start.value = String(plan?.scope.start ?? 1); count.value = String(plan?.scope.count ?? 0); daily.value = String(plan?.daily ?? 10);
    }
    async function run(operation: string, previewJobId?: string) {
        const series = currentOpenedSeriesState.value;
        if (!series || !start.reportValidity() || !count.reportValidity()) return;
        active?.abort(); const controller = new AbortController(); active = controller;
        const signal = controller.signal;
        if (operation === "report" || operation === "refresh") {
            scope = {start: Number(start.value), count: Number(count.value)};
            report = undefined; results.classList.add("hidden");
        }
        const payload = {...scope, revision: report?.revision, previewJobId, selected: operation === "report" || operation === "refresh" ? plan?.selected || [] : selectedRows().map(row => row.id)};
        status.textContent = lt("preparingReport"); loadButton.disabled = true; refresh.disabled = true;
        preview.disabled = true; simulate.disabled = true; save.disabled = true;
        try {
            const {response, data} = await libraryStartJob(`/library/series/${encodeURIComponent(series.id)}/vocabulary-preparation/${operation}`, {
                method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(payload), signal,
            });
            const job = data.job as LibraryJobData["job"];
            if (!response.ok || !job?.id) throw new Error(getApiErrorMessage(data, lt("reportFailed")));
            const result = await pollLibraryJob(job.id, {failureMessage: lt("reportFailed"), signal});
            if (signal.aborted || !result) return;
            if (operation === "report" || operation === "refresh") {
                report = result as unknown as Report;
                selected = new Set(plan?.scope.start === scope.start && plan?.scope.count === scope.count ? plan.selected : []);
                results.classList.remove("hidden"); render();
                status.textContent = `${lt("preparationCoverage")} ${report.subtitleEpisodeCount}/${report.episodeCount} · ${lt("preparationSnapshot")} ${report.updatedAt || "?"}`;
                if ((report.analyzedEpisodeCount ?? report.subtitleEpisodeCount) < report.episodeCount || report.incompleteCueCount) status.textContent += ` · ${lt("preparationIncomplete")} (${report.analyzedEpisodeCount ?? report.subtitleEpisodeCount}/${report.episodeCount})`;
                if (report.stale) status.textContent += ` · ${lt("preparationStale")}`;
                if (!report.rows.length) status.textContent += ` · ${lt("preparationEmpty")}`;
            } else {
                if (operation !== "apply" && JSON.stringify(payload.selected) !== JSON.stringify(selectedRows().map(row => row.id))) {
                    status.textContent = "";
                    return;
                }
                updateSelection();
                if (operation === "simulate") {
                    const before = result.before as Totals, after = result.after as Totals;
                    const pct = (value: Totals) => value.total ? `${(100 * value.known / value.total).toFixed(1)}%` : "?";
                    const heading = document.createElement("p"); heading.textContent = `${lt("preparationSimulation")} ${pct(before)} → ${pct(after)}`;
                    details.append(heading);
                    const list = document.createElement("ul");
                    before.bins.forEach((value, index) => {const li = document.createElement("li"); li.textContent = `i+${index}${index === 5 ? "+" : ""}: ${value} → ${after.bins[index]}`; list.append(li);});
                    details.append(list, document.createTextNode(lt("preparationComprehension")));
                } else if (operation === "preview") {
                    const cards = result.cards as {word: string; deck: string; due: number; targetDue?: number}[];
                    const summary = document.createElement("p"); summary.textContent = `${lt("preparationActualCards")} ${cards.length} · ${lt("preparationSkipped")} ${(result.skipped as string[]).length}`;
                    const list = document.createElement("ol");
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
                    if (result.reason) details.append(document.createTextNode(String(result.reason)));
                    if (result.canApply) {
                        const confirm = document.createElement("button"); confirm.type = "button"; confirm.className = "button primary";
                        confirm.textContent = lt("preparationConfirmReposition");
                        confirm.addEventListener("click", () => { confirm.disabled = true; details.replaceChildren(); void run("apply", job.id); });
                        details.append(confirm);
                    }
                } else if (operation === "apply") {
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
            if (!signal.aborted) status.textContent = error instanceof Error ? error.message : lt("reportFailed");
        } finally {
            if (active === controller) {
                active = undefined; loadButton.disabled = false; refresh.disabled = false;
                preview.disabled = !selectedRows().length || Boolean(report?.stale); simulate.disabled = !selectedRows().length; save.disabled = !selectedRows().length;
            }
        }
    }
    document.addEventListener("coverage-series-changed", reset);
    start.addEventListener("change", () => { active?.abort(); report = undefined; results.classList.add("hidden"); loadButton.disabled = false; refresh.disabled = false; });
    count.addEventListener("change", () => { active?.abort(); report = undefined; results.classList.add("hidden"); loadButton.disabled = false; refresh.disabled = false; });
    loadButton.addEventListener("click", () => void run("report"));
    refresh.addEventListener("click", () => void run("refresh"));
    preview.addEventListener("click", () => void run("preview"));
    simulate.addEventListener("click", () => void run("simulate"));
    sort.addEventListener("change", render); minimum.addEventListener("change", render);
    document.querySelectorAll<HTMLButtonElement>("[data-preparation-select]").forEach(button => button.addEventListener("click", () => {
        selected = new Set(visible().slice(0, Number(button.dataset.preparationSelect)).map(row => row.id)); render();
    }));
    save.addEventListener("click", () => {
        if (!daily.reportValidity()) return;
        plan = {scope, selected: selectedRows().map(row => row.id), daily: Number(daily.value)};
        try { localStorage.setItem(planKey(), JSON.stringify(plan)); updateSelection(); status.textContent = lt("preparationSaved"); }
        catch (error) { status.textContent = String(error); }
    });
}
