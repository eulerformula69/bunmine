import { miningScope, readMiningFilters, type MiningForecastStart } from "./mining-scope.js";
import { episodeScopeText, scopePayload } from "./episode-range.js";
import { getApiErrorMessage } from "../core/api.js";
import { pollLibraryJob } from "./job-polling.js";
import { libraryStartJob } from "./library-api.js";
import { lt } from "./library-i18n.js";
import { currentOpenedSeriesState } from "./library-state.js";
import { runPreparationJob } from "./vocabulary-preparation-api.js";
import { renderSimulation } from "./vocabulary-preparation-view.js";
import type { LibraryJobData } from "./library-types.js";
import type { Scope } from "./vocabulary-preparation-model.js";

type PreparationSelection = {scope: Scope; resolvedEpisodeIds?: number[]; revision?: string; selected: string[]; count: number; open?: boolean; run?: boolean};

export function bindVocabularySimulation() {
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const runButton = byId<HTMLButtonElement>("simulationRun");
    if (!runButton) return;
    const scope = miningScope("simulation");
    const status = byId("simulationStatus"), output = byId("simulationOutput");
    const scopeSummary = byId("simulationScope");
    const deckButton = byId<HTMLButtonElement>("simulationModeDeck");
    const miningButton = byId<HTMLButtonElement>("simulationModeMining");
    const deckOptions = byId("simulationDeckOptions"), miningOptions = byId("simulationMiningOptions");
    const deckSelection = byId("simulationDeckSelection");
    const count = byId<HTMLInputElement>("simulationMiningCount");
    const minScore = byId<HTMLInputElement>("simulationMinScore"), minQ = byId<HTMLInputElement>("simulationMinQ");
    const maxUnknown = byId<HTMLSelectElement>("simulationMaxUnknown");
    let mode: "deck" | "mining" = "deck";
    let preparation: PreparationSelection | undefined;
    let active: AbortController | undefined;
    let seriesId = "";
    let sourceRecipe: MiningForecastStart | undefined;
    function updateScope(result?: Record<string, unknown>) {
        const currentIds = mode === "deck" ? preparation?.resolvedEpisodeIds ?? preparation?.scope.episodeIds
            : sourceRecipe?.episodeIds ?? scope.selection(false)?.episodeIds;
        const ids = Array.isArray(result?.episodeIds) ? result.episodeIds as number[] : currentIds;
        const description = ids?.length ? episodeScopeText(ids,
            typeof result?.analyzedEpisodeCount === "number" ? result.analyzedEpisodeCount : undefined,
            typeof result?.subtitleEpisodeCount === "number" ? result.subtitleEpisodeCount : undefined)
            : mode === "mining" ? scope.describe() : "";
        scopeSummary.textContent = description
            ? lt(mode === "deck" ? "forecastFromPreparation" : "forecastFromRecommendations") + " · " + description : "";
    }

    function resetOutput() {
        output.replaceChildren();
        output.classList.add("hidden");
        status.textContent = "";
    }
    function renderSelection() {
        const ready = Boolean(preparation?.revision && preparation.selected.length);
        runButton.classList.toggle("hidden", mode === "deck" && !ready);
        byId("simulationGoPreparation").classList.toggle("primary", !ready);
        byId("simulationGoPreparation").classList.toggle("secondary", ready);
        deckSelection.textContent = preparation?.count
            ? `${lt("preparationSelected")} ${preparation.count}`
            : lt("simulationNoSelection");
        updateScope();
    }
    function setMode(next: "deck" | "mining") {
        mode = next;
        invalidate();
        renderSelection();
        deckButton.setAttribute("aria-pressed", String(mode === "deck"));
        miningButton.setAttribute("aria-pressed", String(mode === "mining"));
        deckOptions.classList.toggle("hidden", mode !== "deck");
        miningOptions.classList.toggle("hidden", mode !== "mining");
    }
    function invalidate() {
        active?.abort();
        active = undefined;
        runButton.disabled = false;
        resetOutput();
    }
    document.addEventListener("vocabulary-synced", invalidate);
    document.addEventListener("mining-saved", invalidate);
    document.addEventListener("library-known-basic-added", invalidate);
    deckButton.addEventListener("click", () => mode !== "deck" && setMode("deck"));
    miningButton.addEventListener("click", () => mode !== "mining" && setMode("mining"));
    function openForecast() {
        document.querySelector<HTMLButtonElement>('[data-tool="simulation"]')?.click();
    }
    document.addEventListener("simulation-recommendations-selection", event => {
        const source = (event as CustomEvent<MiningForecastStart>).detail;
        if (!source?.episodeIds.length || !source.revision) return;
        sourceRecipe = {episodeIds: [...source.episodeIds], filters: {...source.filters}, revision: source.revision};
        scope.selection(false);
        scope.from.value = String(sourceRecipe.episodeIds[0]);
        scope.length.value = String(sourceRecipe.episodeIds.length);
        scope.frequency.value = String(source.filters.minFrequency);
        maxUnknown.value = String(source.filters.maxUnknown);
        minScore.value = String(source.filters.minScore);
        minQ.value = String(source.filters.minQ);
        setMode("mining");
        openForecast();
        void runForecast();
    });
    byId<HTMLButtonElement>("simulationGoPreparation").addEventListener("click", () => {
        document.querySelector<HTMLButtonElement>('[data-tool="preparation"]')?.click();
    });
    document.addEventListener("simulation-preparation-selection", event => {
        preparation = (event as CustomEvent<PreparationSelection>).detail;
        if (preparation.open) {
            setMode("deck");
            if (preparation.run) {
                const selection = preparation;
                queueMicrotask(() => {
                    if (mode === "deck" && preparation === selection) void runForecast();
                });
            }
        } else if (mode === "deck") {
            invalidate();
            renderSelection();
        }
    });
    document.addEventListener("coverage-series-changed", () => {
        const id = String(currentOpenedSeriesState.value?.id ?? "");
        if (id !== seriesId) {
            active?.abort();
            active = undefined;
            runButton.disabled = false;
            preparation = undefined;
            sourceRecipe = undefined;
            scope.reset();
            seriesId = id;
            renderSelection();
            resetOutput();
        }
    });
    document.addEventListener("simulation-tools-opened", () => {
        seriesId = String(currentOpenedSeriesState.value?.id ?? "");
        renderSelection();
    });

    for (const element of [scope.from, scope.length]) {
        const changeRange = () => { sourceRecipe = undefined; invalidate(); updateScope(); };
        element.addEventListener("input", changeRange);
        element.addEventListener("change", changeRange);
    }
    for (const element of [minScore, minQ, maxUnknown, scope.frequency]) {
        const changeFilters = () => { sourceRecipe = undefined; invalidate(); updateScope(); };
        element.addEventListener("input", changeFilters);
        element.addEventListener("change", changeFilters);
    }
    count.addEventListener("input", () => { invalidate(); updateScope(); });
    runButton.addEventListener("click", () => void runForecast());
    async function runForecast() {
        const series = currentOpenedSeriesState.value;
        if (!series || active) return;
        if (mode === "deck" && (!preparation?.revision || !preparation.selected.length)) {
            status.textContent = lt("simulationNoSelection");
            return;
        }
        const recipe = mode === "mining" ? sourceRecipe : undefined;
        const range = mode === "mining" ? recipe ?? scope.selection() : null;
        const filters = mode === "mining" ? recipe?.filters ?? readMiningFilters("simulation") : null;
        if (mode === "mining" && (!range || !filters || !count.reportValidity())) return;
        const controller = new AbortController();
        active = controller;
        runButton.disabled = true;
        resetOutput();
        status.textContent = lt("preparingReport");
        try {
            let result: Record<string, unknown>;
            if (mode === "deck") {
                const selection = preparation!;
                const payload = {...scopePayload(selection.scope), revision: selection.revision, selected: selection.selected};
                const response = await runPreparationJob(series.id, "simulate", payload, controller.signal, () => {});
                result = response.result as Record<string, unknown>;
            } else {
                const started = await libraryStartJob(
                    `/library/series/${encodeURIComponent(series.id)}/mining-simulation`,
                    {method: "POST", headers: {"Content-Type": "application/json"},
                        body: JSON.stringify({
                            episodeIds: range?.episodeIds,
                            ...filters,
                            count: Number(count.value),
                            expectedRevision: recipe?.revision,
                        }),
                    },
                );
                const job = started.data.job as LibraryJobData["job"];
                if (!started.response.ok || !job?.id) throw new Error(getApiErrorMessage(started.data, lt("reportFailed")));
                result = await pollLibraryJob(job.id, {
                    subscription: job.subscription, failureMessage: lt("reportFailed"), signal: controller.signal,
                    failureMessageForJob: failed => failed.result?.errorCode === "STALE_RECOMMENDATIONS"
                        ? lt("forecastStale") : undefined,
                }) as Record<string, unknown>;
            }
            if (controller.signal.aborted || String(currentOpenedSeriesState.value?.id) !== String(series.id)) return;
            if (result?.errorCode === "STALE_RECOMMENDATIONS" ||
                (recipe && result?.ok !== false && result?.revision !== recipe.revision)) {
                throw new Error(lt("forecastStale"));
            }
            if (result?.ok === false || !result?.before || !result?.after) throw new Error(String(result?.error || lt("reportFailed")));
            output.classList.remove("hidden");
            updateScope(result);
            renderSimulation(output, result);
            status.textContent = "";
        } catch (error) {
            if (!controller.signal.aborted) status.textContent = error instanceof Error ? error.message : lt("reportFailed");
        } finally {
            if (active === controller) { active = undefined; runButton.disabled = false; }
        }
    }
    renderSelection();
}
