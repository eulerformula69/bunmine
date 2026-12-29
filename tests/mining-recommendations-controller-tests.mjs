import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom("library");
const {currentOpenedSeriesState, currentOpenedEpisodesState} = await import("../dist/esm/library/library-state.js");
const {bindMiningRecommendations} = await import("../dist/esm/library/mining-recommendations-controller.js");
const {bindVocabularySimulation} = await import("../dist/esm/library/vocabulary-simulation-controller.js");
const episodes = [
    {id: 11, episodeNumber: 1, seasonNumber: 1, title: "One", hasSubtitle: true},
    {id: 31, episodeNumber: 3, seasonNumber: 1, title: "First season", hasSubtitle: true},
    {id: 41, episodeNumber: 4, seasonNumber: 1, title: "Ignored", isIgnored: true},
    {id: 51, episodeNumber: 5, seasonNumber: 1, title: "No subtitles", hasSubtitle: false},
    {id: 91, episodeNumber: null, seasonNumber: 1, title: "Special", hasSubtitle: true},
    {id: 231, episodeNumber: 3, seasonNumber: 2, title: "Second season", hasSubtitle: true},
];
currentOpenedEpisodesState.value = episodes;
const byId = id => document.getElementById(id);
let revision = "first";
let jobs = 0, audioChecks = 0;
let groups = [], requested, saved, simulated, preparationSimulation;
let forecastRequests = 0, staleForecast = false;
globalThis.fetch = async (url, options) => {
    if (url.includes("/revision")) return Response.json({revision});
    if (url.endsWith("/mining-recommendations") && options.method === "POST") {
        requested = JSON.parse(options.body);
        jobs++;
        return Response.json({job: {id: "mining"}});
    }
    if (url.endsWith("/mining-recommendations/audio")) {
        assert.equal(JSON.parse(options.body).episodeId, 31);
        if (!audioChecks++) return Response.json({}, {status: 409});
        return Response.json({level: "quiet", rms: -36, peak: -21, quietPercent: 33});
    }
    if (url.endsWith("/mining-recommendations/save")) {
        saved = JSON.parse(options.body);
        return Response.json({ok: true, candidateId: 7});
    }
    if (url.endsWith("/mining-simulation") && options.method === "POST") {
        simulated = JSON.parse(options.body);
        forecastRequests++;
        return Response.json({job: {id: "forecast"}});
    }
    if (url.endsWith("/vocabulary-preparation/simulate")) {
        preparationSimulation = JSON.parse(options.body);
        return Response.json({job: {id: "deck-forecast"}});
    }
    const before = {known: 1, total: 2, bins: [0, 1, 0, 0, 0, 0]};
    const after = {known: 2, total: 2, bins: [1, 0, 0, 0, 0, 0]};
    if (url.endsWith("/jobs/deck-forecast")) return Response.json({job: {status: "completed", result: {
        ok: true, before, after, selectedCount: 1, appliedCount: 1,
        selectedTargets: [{targetId: "deck:魚", word: "魚", reading: "さかな"}], episodeIds: [31],
    }}});
    if (url.endsWith("/jobs/forecast") && staleForecast) return Response.json({job: {
        status: "failed", error: "Internal stale fixture", result: {ok: false, errorCode: "STALE_RECOMMENDATIONS"},
    }});
    if (url.endsWith("/jobs/forecast")) return Response.json({job: {status: "completed", result: {
        ok: true, revision, before, after,
        selectedCount: 1, availableCount: 2, appliedCount: 1,
        selectedTargets: [{targetId: "猫[ねこ]", word: "猫", reading: "ねこ"}],
        episodeIds: [31, 51], episodeCount: 2, subtitleEpisodeCount: 1,
    }}});
    if (url.endsWith("/jobs/mining")) {
        const projected = groups.filter(group => group.seriesCount >= (requested?.minFrequency ?? 1));
        return Response.json({job: {status: "completed", result: {
            ok: true, revision, groups: projected, uniqueTargets: projected.length, episodeIds: requested?.episodeIds,
            episodeCount: requested?.episodeIds?.length ?? 5, subtitleEpisodeCount: requested?.episodeIds ? 1 : 4,
        }}});
    }
    throw new Error(url);
};
const wait = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));
const open = () => document.dispatchEvent(new Event("recommendations-tools-opened"));
currentOpenedSeriesState.value = {id: 42};
bindMiningRecommendations();
bindVocabularySimulation();
open(); await wait();
assert.equal(jobs, 1);
assert.ok(document.getElementById("recommendationsOutput").textContent);
open(); await wait();
assert.equal(jobs, 1, "empty result is cached too");
currentOpenedSeriesState.value = {id: 43};
document.dispatchEvent(new Event("coverage-series-changed"));
currentOpenedSeriesState.value = {id: 42};
document.dispatchEvent(new Event("coverage-series-changed"));
open(); await wait();
assert.equal(jobs, 1, "reopening a series reuses its saved results");
revision = "changed";
open(); await wait();
assert.equal(jobs, 2, "changed revision starts a new job");
const rec = {id: "abc", word: "猫", episodeId: 31, sentence: "猫だ", start: 5, score: 90,
    Q: 92, D: 100, seriesCount: 3, unknownCount: 1, reasons: []};
groups = [{word: rec.word, seriesCount: 3, best: rec, alternatives: []}];
const from = byId("recommendationsFrom");
const labels = Object.fromEntries([...from.options].map(option => [option.value, option.textContent]));
assert.equal(labels[41], undefined);
assert.match(labels[91], /Special/);
assert.notEqual(labels[31], labels[231], "episodes with the same number in different seasons are distinguishable");
from.value = "31";
const length = byId("recommendationsLength");
length.value = "2";
length.dispatchEvent(new Event("change"));
await wait();
assert.deepEqual(requested.episodeIds, [31, 51], "range starts at the real S1E3 and retains missing subtitles");
const frequency = document.querySelector("#recommendationsFrequency");
frequency.value = "4";
frequency.dispatchEvent(new Event("input"));
assert.equal(byId("recommendationsSimulate").disabled, true, "an older result cannot generate a forecast");
await wait(250);
assert.equal(document.querySelector(".recommendation-card"), null);
const jobsBefore = jobs;
frequency.value = "3";
frequency.dispatchEvent(new Event("input"));
for (const [id, value] of [["recommendationsMaxUnknown", "2"], ["recommendationsMinScore", "65"], ["recommendationsMinQ", "40"]]) {
    const input = byId(id);
    input.value = value;
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input"));
}
assert.equal(jobs, jobsBefore, "rapid edits don't individually start a server job");
await wait(250);
assert.equal(jobs, jobsBefore + 1);
assert.deepEqual(requested, {mode: "tools", maxExamples: 3, episodeIds: [31, 51],
    minFrequency: 3, maxUnknown: 2, minScore: 65, minQ: 40});
byId("recommendationsSimulate").click();
assert.equal(byId("simulationFrom").value, "31");
assert.equal(byId("simulationLength").value, "2");
assert.equal(byId("simulationMaxUnknown").value, "2");
assert.equal(byId("simulationMinScore").value, "65");
assert.equal(byId("simulationMinQ").value, "40");
await wait();
assert.equal(forecastRequests, 1, "the Recommendations action launches one read-only forecast");
assert.deepEqual(simulated, {episodeIds: [31, 51], minFrequency: 3, count: 20, maxUnknown: 2,
    minScore: 65, minQ: 40, expectedRevision: revision});
assert.match(byId("simulationOutput").textContent, /50\.0%.*100\.0%/);
assert.match(byId("simulationOutput").textContent, /i\+0.*0\.0%.*100\.0%/s);
assert.match(byId("simulationOutput").textContent, /猫 \(ねこ\)/);
assert.match(byId("simulationOutput").textContent, /i\+5\+/);
staleForecast = true;
byId("recommendationsSimulate").click();
await wait();
assert.equal(forecastRequests, 2);
assert.equal(byId("simulationOutput").classList.contains("hidden"), true);
assert.equal(byId("simulationStatus").textContent.includes("recommendations changed"), true);
staleForecast = false;
const audio = document.querySelector(".check-audio");
audio.click();
await wait();
assert.match(audio.textContent, /Retry/);
audio.click();
await wait();
assert.match(audio.textContent, /Low volume.*-36.*-21.*33%/);
assert.equal(saved, undefined);
document.querySelector(".recommendation-actions button.primary").click();
await wait();
assert.deepEqual(saved, {id: "abc", word: "猫", episodeId: 31, sentence: "猫だ", start: 5});
assert.equal(document.querySelector(".recommendation-card"), null);
groups = Array.from({length: 201}, (_, index) => {
    const word = "word " + index;
    return {word, seriesCount: 3, best: {...rec, id: "cap-" + index, word}, alternatives: []};
});
byId("recommendationsLoad").click();
await wait();
assert.equal(document.querySelectorAll(".recommendation-card").length, 200);
assert.match(byId("recommendationsOutput").textContent, /Showing 200 of 201 words/);
assert.equal(document.querySelector(".recommendation-word strong").textContent, "word 0",
    "the frontend preserves the server's ranking order");

document.dispatchEvent(new CustomEvent("simulation-preparation-selection", { detail: {
    scope: {start: 2, count: 1, episodeIds: [31]}, resolvedEpisodeIds: [31],
    revision: "prep", selected: ["deck:魚"], count: 1, open: true, run: true,
} }));
await wait();
assert.deepEqual(preparationSimulation, {episodeIds: [31], selected: ["deck:魚"], revision: "prep"});
assert.match(byId("simulationOutput").textContent, /魚 \(さかな\)/);

dom.window.close();
console.log("Mining recommendations controller: empty results, reopen and revision invalidation passed");
