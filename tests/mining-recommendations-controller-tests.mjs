import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom("library");
const {currentOpenedSeriesState, currentOpenedEpisodesState} = await import("../dist/esm/library/library-state.js");
const {bindMiningRecommendations} = await import("../dist/esm/library/mining-recommendations-controller.js");
let revision = "first";
let jobs = 0, audioChecks = 0;
let groups = [], requested, saved;
globalThis.fetch = async (url, options) => {
    if (url.endsWith("/revision")) return Response.json({revision});
    if (url.endsWith("/mining-recommendations") && options.method === "POST") {
        requested = JSON.parse(options.body);
        jobs++;
        return Response.json({job: {id: "mining"}});
    }
    if (url.endsWith("/mining-recommendations/audio")) {
        assert.equal(JSON.parse(options.body).episodeId, 9);
        if (!audioChecks++) return Response.json({}, {status: 409});
        return Response.json({level: "quiet", rms: -36, peak: -21, quietPercent: 33});
    }
    if (url.endsWith("/mining-recommendations/save")) {
        saved = JSON.parse(options.body);
        return Response.json({ok: true, candidateId: 7});
    }
    if (url.endsWith("/jobs/mining")) return Response.json({job: {status: "completed", result: {ok: true, revision, groups}}});
    throw new Error(url);
};
const wait = () => new Promise(resolve => setTimeout(resolve, 30));
const open = () => document.dispatchEvent(new Event("recommendations-tools-opened"));
currentOpenedSeriesState.value = {id: 42};
bindMiningRecommendations();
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
currentOpenedEpisodesState.value = [{id: 5}, {id: 7, isIgnored: true}, {id: 9}, {id: 11}];
const rec = {id: "abc", word: "猫", episodeId: 9, sentence: "猫だ", start: 5, score: 90,
    Q: 92, D: 100, seriesCount: 3, unknownCount: 1, reasons: []};
groups = [{word: rec.word, seriesCount: 3, best: rec, alternatives: []}];
document.querySelector("#recommendationsFrom").value = "2";
const length = document.querySelector("#recommendationsLength");
length.value = "1";
length.dispatchEvent(new Event("change"));
await wait();
assert.deepEqual(requested.episodeIds, [9]);
const frequency = document.querySelector("#recommendationsFrequency");
frequency.value = "4";
frequency.dispatchEvent(new Event("input"));
assert.equal(document.querySelector(".recommendation-card"), null);
frequency.value = "3";
frequency.dispatchEvent(new Event("input"));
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
assert.deepEqual(saved, {id: "abc", word: "猫", episodeId: 9, sentence: "猫だ", start: 5});
assert.equal(document.querySelector(".recommendation-card"), null);
dom.window.close();
console.log("Mining recommendations controller: empty results, reopen and revision invalidation passed");
