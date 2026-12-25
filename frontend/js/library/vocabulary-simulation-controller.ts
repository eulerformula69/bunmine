import { miningScope } from "./mining-scope.js";
import { getApiErrorMessage } from "../core/api.js";
import { pollLibraryJob } from "./job-polling.js";
import { libraryStartJob } from "./library-api.js";
import { lt } from "./library-i18n.js";
import { currentOpenedSeriesState } from "./library-state.js";
import { runPreparationJob } from "./vocabulary-preparation-api.js";
import { renderSimulation } from "./vocabulary-preparation-view.js";
import type { LibraryJobData } from "./library-types.js";
import type { Scope } from "./vocabulary-preparation-model.js";

type PreparationSelection = {scope: Scope; revision?: string; selected: string[]; count: number; open?: boolean};
type MiningResult = {ok: boolean; before: unknown; after: unknown; selectedCount: number; appliedCount: number; availableCount: number; selectedWords: string[]; error?: string};

export function bindVocabularySimulation() {
    const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
    const runButton = byId<HTMLButtonElement>("simulationRun");
    if (!runButton) return;
    const scope = miningScope("simulation");
    const status = byId("simulationStatus"), output = byId("simulationOutput");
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
    byId<HTMLButtonElement>("recommendationsSimulate").addEventListener("click", () => {
        const source = miningScope("recommendations");
        scope.from.value = source.from.value;
        scope.length.value = source.length.value;
        scope.frequency.value = source.frequency.value;
        maxUnknown.value = byId<HTMLSelectElement>("recommendationsMaxUnknown").value;
        minScore.value = byId<HTMLInputElement>("recommendationsMinScore").value;
        minQ.value = byId<HTMLInputElement>("recommendationsMinQ").value;
        setMode("mining");
        document.querySelector<HTMLButtonElement>('[data-tool="simulation"]')?.click();
    });
    byId<HTMLButtonElement>("simulationGoPreparation").addEventListener("click", () => {
        document.querySelector<HTMLButtonElement>('[data-tool="preparation"]')?.click();
    });
    document.addEventListener("simulation-preparation-selection", event => {
        preparation = (event as CustomEvent<PreparationSelection>).detail;
        if (preparation.open) setMode("deck");
        else if (mode === "deck") {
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

    for (const element of [count, minScore, minQ, maxUnknown, scope.from, scope.length, scope.frequency]) {
        element.addEventListener("input", invalidate);
    }
    runButton.addEventListener("click", async () => {
        const series = currentOpenedSeriesState.value;
        if (!series || active) return;
        if (mode === "deck" && (!preparation?.revision || !preparation.selected.length)) {
            status.textContent = lt("simulationNoSelection");
            return;
        }
        const range = mode === "mining" ? scope.selection() : null;
        if (mode === "mining" && !range) return;
        if (mode === "mining" && (![count, minScore, minQ].every(input => input.reportValidity()))) return;
        const controller = new AbortController();
        active = controller;
        runButton.disabled = true;
        resetOutput();
        status.textContent = lt("preparingReport");
        try {
            let result: Record<string, unknown>;
            if (mode === "deck") {
                const selection = preparation!;
                const payload = {...selection.scope, revision: selection.revision, selected: selection.selected};
                const response = await runPreparationJob(series.id, "simulate", payload, controller.signal, () => {});
                result = response.result as Record<string, unknown>;
            } else {
                const started = await libraryStartJob(
                    `/library/series/${encodeURIComponent(series.id)}/mining-simulation`,
                    {method: "POST", headers: {"Content-Type": "application/json"},
                        body: JSON.stringify({
                            episodeIds: range?.episodeIds,
                            minFrequency: range && range.minFrequency > 1 ? range.minFrequency : undefined,
                            count: Number(count.value),
                            maxUnknown: Number(maxUnknown.value),
                            minScore: Number(minScore.value),
                            minQ: Number(minQ.value),
                        }),
                    },
                );
                const job = started.data.job as LibraryJobData["job"];
                if (!started.response.ok || !job?.id) throw new Error(getApiErrorMessage(started.data, lt("reportFailed")));
                result = await pollLibraryJob(job.id, {subscription: job.subscription, failureMessage: lt("reportFailed"), signal: controller.signal}) as Record<string, unknown>;
            }
            if (controller.signal.aborted || String(currentOpenedSeriesState.value?.id) !== String(series.id)) return;
            if (result?.ok === false || !result?.before || !result?.after) throw new Error(String(result?.error || lt("reportFailed")));
            output.classList.remove("hidden");
            if (mode === "mining") {
                const mined = result as unknown as MiningResult;
                const summary = document.createElement("p");
                summary.textContent = `${lt("simulationSelected")}: ${mined.selectedCount} / ${mined.availableCount} · ${lt("simulationMatched")}: ${mined.appliedCount}`;
                output.append(summary);
            }
            renderSimulation(output, result);
            status.textContent = "";
        } catch (error) {
            if (!controller.signal.aborted) status.textContent = error instanceof Error ? error.message : lt("reportFailed");
        } finally {
            if (active === controller) { active = undefined; runButton.disabled = false; }
        }
    });
    renderSelection();
}
