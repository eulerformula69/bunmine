import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom("library");
const { currentOpenedSeriesState } = await import("../dist/esm/library/library-state.js");
const { bindVocabularyPreparation } = await import("../dist/esm/library/vocabulary-preparation-controller.js");
const { bindVocabularySimulation } = await import("../dist/esm/library/vocabulary-simulation-controller.js");
currentOpenedSeriesState.value = {id: 42};
const makeRow = (id, word, count, firstOrder) => ({id, word, count, firstOrder, reading: "", deck: "A", episodes: [1],
    firstEpisode: "One", firstEpisodeId: 1, firstStart: firstOrder, example: "<script>example</script>", cardIds: [firstOrder + 1]});
const rows = [makeRow("cat", "猫", 4, 2), makeRow("dog", "犬", 2, 1)];
const requests = [];
let operation;
let result = {rows, revision: "test", episodeCount: 2, subtitleEpisodeCount: 1, updatedAt: "2026-12-19", stale: false};
globalThis.fetch = async (url, options) => {
    if (url.endsWith("/known-anki-words/refresh")) {
        requests.push({operation: "sync"});
        return Response.json({updatedAt: "2026-12-22T08:25:58Z"});
    }
    if (url.includes("/vocabulary-preparation/revision?")) {
        return Response.json({revision: result.revision});
    }
    if (url.endsWith("/vocabulary-preparation/addon-status")) return Response.json({status: "ready"});
    if (url.includes("/vocabulary-preparation/")) {
        operation = url.split("/").at(-1);
        requests.push({operation, payload: JSON.parse(options.body)});
        return Response.json({job: {id: "sample"}});
    }
    if (url.endsWith("/jobs/sample")) {
        const values = operation === "simulate" ? {before: {known: 0, total: 4, bins: [0, 0, 1, 0, 0, 0]}, after: {known: 2, total: 4, bins: [0, 1, 0, 0, 0, 0]}} : result;
        return Response.json({job: {status: "completed", result: values}});
    }
    throw new Error(url);
};
const $ = id => document.getElementById(id);
const wait = () => new Promise(resolve => setTimeout(resolve, 30));
bindVocabularyPreparation();
bindVocabularySimulation();
assert.ok($("simulationRun").classList.contains("hidden"));
$("recommendationsMaxUnknown").value = "2";
$("recommendationsMinScore").value = "65";
$("recommendationsMinQ").value = "40";
$("recommendationsSimulate").click();
assert.equal($("simulationMaxUnknown").value, "2");
assert.equal($("simulationMinScore").value, "65");
assert.equal($("simulationMinQ").value, "40");
assert.ok(!$("simulationRun").classList.contains("hidden"));
$("simulationModeDeck").click();
assert.ok($("simulationRun").classList.contains("hidden"));
document.dispatchEvent(new Event("coverage-series-changed"));
$("preparationLoad").click(); await wait();
assert.equal($("preparationRows").rows.length, 2);
assert.equal($("preparationRows").querySelectorAll("input:checked").length, 0);
assert.equal($("preparationRows").querySelectorAll("script").length, 0);
assert.match($("preparationStatus").textContent, /1\/2/);
assert.equal($("preparationMetricWords").textContent, "0");
assert.equal($("preparationMetricCards").textContent, "0");
assert.equal($("preparationPreview").textContent.trim(), "Preview Anki queue");
const reportRequests = requests.length;
document.dispatchEvent(new Event("preparation-tools-opened")); await wait();
assert.equal(requests.length, reportRequests, "unchanged preparation uses the cached report");
assert.equal($("preparationRows").rows.length, 2);
document.querySelector("[data-preparation-sort=first]").click();
assert.match($("preparationRows").rows[0].textContent, /犬/);
const row = $("preparationRows").rows[0];
row.cells[2].click();
assert.equal(row.querySelector("details").open, true);
row.cells[2].click();
assert.equal(row.querySelector("details").open, false);
$("preparationRows").querySelector("input").click();
assert.equal($("preparationMetricWords").textContent, "1");
assert.equal($("preparationMetricCards").textContent, "1");
$("preparationSimulate").click();
assert.equal($("simulationModeDeck").getAttribute("aria-pressed"), "true");
assert.match($("simulationDeckSelection").textContent, /1/);
assert.ok(!$("simulationRun").classList.contains("hidden"));
$("simulationRun").click(); await wait();
assert.equal($("simulationOutput").classList.contains("hidden"), false);
assert.deepEqual(requests.at(-1), {operation: "simulate", payload: {start: 1, count: 0, revision: "test", selected: ["dog"]}});
$("simulationModeDeck").click();
assert.match($("simulationOutput").textContent, /50.0%/);
$("preparationSave").click();
assert.deepEqual(JSON.parse(localStorage.getItem("bunmine.preparation.plan.42")).selected, ["dog"]);
assert.match($("preparationPlanStatus").textContent, /Local plan saved/);
assert.match($("preparationSelection").textContent, /Learned words 0\/1.*1\/1/);
$("preparationDetailsClose").click();
assert.equal($("preparationDetailsPanel").classList.contains("hidden"), true);
$("preparationStart").value = "16";
$("preparationEnd").value = "24";
$("preparationEnd").dispatchEvent(new Event("change"));
$("preparationLoad").click(); await wait();
assert.equal(requests.at(-1).payload.start, 16);
assert.equal(requests.at(-1).payload.count, 9);
$("preparationStart").value = "25";
$("preparationLoad").click();
assert.equal(requests.at(-1).payload.start, 16);
$("preparationStart").value = "16";
$("preparationEnd").value = "";
$("preparationLoad").click(); await wait();
assert.equal(requests.at(-1).payload.count, 0);
const beforeBasic = requests.length;
result = {...result, revision: "changed"};
document.dispatchEvent(new Event("library-known-basic-added"));
await wait();
assert.deepEqual(requests.slice(beforeBasic).map(r => r.operation), ["report"]);
$("tool-nav-preparation").setAttribute("aria-pressed", "false");
$("tool-nav-coverage").setAttribute("aria-pressed", "true");
$("vocabularySync").click();
await wait();
assert.equal(requests.at(-1).operation, "sync");
assert.equal($("vocabularySync").disabled, false);
currentOpenedSeriesState.value = {id: 43};
document.dispatchEvent(new Event("coverage-series-changed"));
assert.equal($("preparationResults").classList.contains("hidden"), true);
console.log("vocabulary preparation controller tests passed");
dom.window.close();
