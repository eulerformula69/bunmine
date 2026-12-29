import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom("library");
const { currentOpenedSeriesState, currentOpenedEpisodesState } = await import("../dist/esm/library/library-state.js");
const { bindVocabularyPreparation } = await import("../dist/esm/library/vocabulary-preparation-controller.js");
const { bindVocabularySimulation } = await import("../dist/esm/library/vocabulary-simulation-controller.js");
currentOpenedSeriesState.value = {id: 42};
const episodes = [
    {id: 31, episodeNumber: 3, seasonNumber: 1, title: "First season", hasSubtitle: true},
    {id: 41, episodeNumber: 4, seasonNumber: 1, title: "Ignored", isIgnored: true},
    {id: 51, episodeNumber: 5, seasonNumber: 1, title: "No subtitles", hasSubtitle: false},
    {id: 91, episodeNumber: null, seasonNumber: 1, title: "Special", hasSubtitle: true},
    {id: 231, episodeNumber: 3, seasonNumber: 2, title: "Second season", hasSubtitle: true},
];
currentOpenedEpisodesState.value = episodes;
const makeRow = (id, word, count, firstOrder) => ({id, word, count, firstOrder, reading: "", deck: "A", episodes: [1],
    firstEpisode: "One", firstEpisodeId: 1, firstStart: firstOrder, example: "<script>example</script>", cardIds: [firstOrder + 1]});
const rows = [makeRow("cat", "猫", 4, 2), makeRow("dog", "犬", 2, 1)];
const requests = [], revisionQueries = [];
let operation, payload, finishApply;
let mayConfirmApply = false;
let result = {rows, revision: "test", episodeCount: 2, subtitleEpisodeCount: 1, updatedAt: "2026-12-19", stale: false};
globalThis.fetch = async (url, options) => {
    if (url.includes("/vocabulary-preparation/revision?")) {
        revisionQueries.push(new URL(url, "http://localhost").searchParams.getAll("episodeIds").map(Number));
        return Response.json({revision: result.revision});
    }
    if (url.endsWith("/vocabulary-preparation/addon-status")) return Response.json({status: "ready"});
    if (url.includes("/vocabulary-preparation/")) {
        operation = url.split("/").at(-1);
        payload = JSON.parse(options.body);
        requests.push({operation, payload});
        if (operation === "apply") assert.ok(mayConfirmApply,
            "selecting, forecasting, previewing or saving must not apply without explicit confirmation");
        return Response.json({job: {id: "sample"}});
    }
    if (url.endsWith("/jobs/sample")) {
        if (operation === "apply") {
            await new Promise(resolve => { finishApply = resolve; });
            return Response.json({job: {status: "completed", result: {status: "applied", verified: 2,
                cards: [{word: "犬", deck: "A", targetDue: 0, actualDue: 0, verified: true},
                    {word: "猫", deck: "A", targetDue: 1, actualDue: 1, verified: true}]}}});
        }
        const values = operation === "simulate"
            ? {before: {known: 0, total: 4, bins: [0, 0, 1, 0, 0, 0]}, after: {known: 2, total: 4, bins: [0, 1, 0, 0, 0, 0]}}
            : operation === "preview" ? {available: true, canApply: true, skipped: [],
                cards: [{word: "犬", deck: "A", due: 2, targetDue: 0}, {word: "猫", deck: "A", due: 3, targetDue: 1}]} : result;
        return Response.json({job: {status: "completed", result: {...values, episodeIds: payload?.episodeIds}}});
    }
    throw new Error(url);
};
const $ = id => document.getElementById(id);
const wait = () => new Promise(resolve => setTimeout(resolve, 30));
bindVocabularyPreparation();
bindVocabularySimulation();
assert.ok($("simulationRun").classList.contains("hidden"));
document.dispatchEvent(new Event("coverage-series-changed"));
const start = $("preparationStart");
const end = $("preparationEnd");
const choose = (select, value) => {
    select.value = String(value);
    assert.equal(select.value, String(value), "chosen ID is available as an option");
    select.dispatchEvent(new Event("change"));
};
const options = Object.fromEntries([...start.options].map(option => [option.value, option.textContent]));
assert.deepEqual(Object.keys(options).filter(value => /^\d+$/.test(value)).sort(), ["231", "31", "51", "91"]);
assert.match(options[31], /3/);
assert.match(options[51], /5/);
assert.match(options[91], /Special/);
assert.notEqual(options[31], options[231], "same episode number in a different season must be distinguishable");
choose(start, 31);
choose(end, 51);
$("preparationLoad").click(); await wait();
assert.deepEqual(requests.at(-1), {operation: "report", payload: {episodeIds: [31, 51], selected: []}});
assert.equal($("preparationRows").rows.length, 2);
assert.equal($("preparationRows").querySelectorAll("input:checked").length, 0);
assert.equal($("preparationRows").querySelectorAll("script").length, 0);
assert.match($("preparationStatus").textContent, /1\/2/);
assert.match($("preparationScope").textContent, /1×3/);
assert.match($("preparationScope").textContent, /1×5/);
assert.match($("preparationScope").textContent, /1\/2/);
assert.equal($("preparationMetricWords").textContent, "0");
assert.equal($("preparationMetricCards").textContent, "0");
assert.equal($("preparationPreview").textContent.trim(), "Preview Anki queue");
const reportRequests = requests.length;
document.dispatchEvent(new Event("preparation-tools-opened")); await wait();
assert.equal(requests.length, reportRequests, "unchanged preparation uses the cached report");
assert.deepEqual(revisionQueries.at(-1), [31, 51]);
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
const minimum = $("preparationMinimum");
const filter = value => {
    minimum.value = String(value);
    minimum.dispatchEvent(new Event("change"));
};
filter(3);
assert.equal($("preparationRows").rows.length, 1);
assert.equal($("preparationRows").querySelectorAll("input:checked").length, 0);
assert.equal($("preparationMetricWords").textContent, "1", "filtering is display-only");
assert.equal($("preparationMetricCards").textContent, "1");
assert.match($("preparationSelectionNotice").textContent, /1 selected outside the filter/);
const beforeForecast = requests.length;
$("preparationSimulate").click(); await wait();
assert.equal($("simulationModeDeck").getAttribute("aria-pressed"), "true");
assert.match($("simulationDeckSelection").textContent, /1/);
assert.deepEqual(requests.slice(beforeForecast).map(request => request.operation), ["simulate"],
    "the Preparation forecast runs exactly once without a second click");
assert.equal($("simulationOutput").classList.contains("hidden"), false);
assert.deepEqual(requests.at(-1),
    {operation: "simulate", payload: {episodeIds: [31, 51], revision: "test", selected: ["dog"]}});
$("simulationModeDeck").click();
assert.match($("simulationOutput").textContent, /50.0%/);
$("preparationSave").click();
const saved = JSON.parse(localStorage.getItem("bunmine.preparation.plan.42"));
assert.deepEqual(saved.selected, ["dog"]);
assert.deepEqual(saved.scope.episodeIds, [31, 51]);
assert.match($("preparationPlanStatus").textContent, /Local plan saved/);
assert.match($("preparationSelection").textContent, /Learned words 0\/1.*1\/1/);
filter(1);
assert.equal($("preparationRows").querySelector('input[aria-label="犬"]').checked, true,
    "widening the filter restores the selected word's visibility without reselecting it");
$("preparationRows").querySelector('input[aria-label="猫"]').click();
filter(3);
$("preparationPreview").click(); await wait();
assert.deepEqual(requests.at(-1), {operation: "preview",
    payload: {episodeIds: [31, 51], revision: "test", selected: ["dog", "cat"]}});
assert.equal($("preparationDetailsPanel").classList.contains("hidden"), false);
filter(1);
assert.equal($("preparationDetailsPanel").classList.contains("hidden"), false,
    "display-only filtering cannot invalidate the same preview set");
$("toolsTab").classList.remove("hidden");
const beforeApply = requests.length;
mayConfirmApply = true;
document.querySelector("#preparationDetails .preparation-preview-actions .primary").click();
await wait();
mayConfirmApply = false;
assert.deepEqual(requests.slice(beforeApply).map(request => request.operation), ["apply"],
    "exactly one fake apply follows the explicit confirmation");
assert.deepEqual(requests.at(-1).payload.selected, ["dog", "cat"]);
assert.equal(requests.at(-1).payload.previewJobId, "sample");
assert.equal(typeof finishApply, "function", "wait for the fake apply result before syncing");
document.dispatchEvent(new Event("vocabulary-synced"));
assert.equal($("preparationDetailsPanel").classList.contains("hidden"), false,
    "sync does not abort verification of a queue change that was already confirmed");
assert.equal($("preparationPreview").disabled, true, "sync revokes the old preview");
finishApply();
await wait();
assert.match($("preparationDetails").textContent, /✓.*犬.*✓.*猫/);
assert.equal(requests.filter(request => request.operation === "apply").length, 1);
result = {...result, rows: [rows[0]], revision: "word-no-longer-new"};
$("preparationLoad").click();
await wait();
assert.equal($("preparationMetricWords").textContent, "2", "cache-miss refresh retains saved and unsaved selections");
assert.equal($("preparationMetricCards").textContent, "1");
assert.match($("preparationSelectionNotice").textContent, /1 selected word/);
const blockedCalls = requests.length;
for (const id of ["preparationSimulate", "preparationSave", "preparationPreview"]) {
    assert.equal($(id).disabled, true, id + " must stop on unavailable selections");
    $(id).click();
}
await wait();
assert.equal(requests.length, blockedCalls);
assert.deepEqual(JSON.parse(localStorage.getItem("bunmine.preparation.plan.42")), saved,
    "an unavailable word cannot silently alter a saved plan");
$("preparationRemoveUnavailable").click();
assert.equal($("preparationMetricWords").textContent, "1");
assert.equal($("preparationRemoveUnavailable").hidden, true);
assert.equal($("preparationPreview").disabled, false);
$("preparationSave").click();
assert.deepEqual(JSON.parse(localStorage.getItem("bunmine.preparation.plan.42")).selected, ["cat"]);
result = {...result, rows, revision: "range-change"};
choose(start, 91);
choose(end, "");
$("preparationLoad").click(); await wait();
assert.deepEqual(requests.at(-1).payload.episodeIds, [91, 231]);
const beforeBasic = requests.length;
result = {...result, revision: "changed"};
document.dispatchEvent(new Event("library-known-basic-added"));
await wait();
assert.deepEqual(requests.slice(beforeBasic).map(r => r.operation), ["report"]);
const legacy = {scope: {start: 2, count: 1}, selected: ["dog"], daily: 10};
localStorage.setItem("bunmine.preparation.plan.43", JSON.stringify(legacy));
currentOpenedSeriesState.value = {id: 43};
currentOpenedEpisodesState.value = episodes.map(episode => ({...episode, id: episode.id + 1000}));
const beforeLegacy = requests.length;
document.dispatchEvent(new Event("coverage-series-changed"));
assert.equal($("preparationResults").classList.contains("hidden"), true);
document.dispatchEvent(new Event("preparation-tools-opened"));
await wait();
for (const request of requests.slice(beforeLegacy)) {
    assert.equal(request.operation, "report");
    assert.deepEqual(request.payload, {start: 2, count: 1, selected: ["dog"]});
}
assert.deepEqual(JSON.parse(localStorage.getItem("bunmine.preparation.plan.43")), legacy,
    "opening a positional plan cannot silently rewrite it with IDs from the new order");
const beforeLegacyPreview = requests.length;
$("preparationPreview").click();
await wait();
assert.equal(requests.length, beforeLegacyPreview, "do not preview a position-only legacy plan");

const stale = {scope: {start: 1, count: 2, episodeIds: [431, 9999]}, selected: ["dog"], daily: 10};
localStorage.setItem("bunmine.preparation.plan.44", JSON.stringify(stale));
currentOpenedSeriesState.value = {id: 44};
currentOpenedEpisodesState.value = episodes.map(episode => ({...episode, id: episode.id + 400}));
const beforeStale = requests.length;
document.dispatchEvent(new Event("coverage-series-changed"));
document.dispatchEvent(new Event("preparation-tools-opened"));
$("preparationLoad").click();
$("preparationPreview").click();
await wait();
assert.equal(requests.length, beforeStale, "a missing saved ID must not widen to the current title");
assert.deepEqual(JSON.parse(localStorage.getItem("bunmine.preparation.plan.44")), stale);
console.log("vocabulary preparation controller tests passed");
dom.window.close();
