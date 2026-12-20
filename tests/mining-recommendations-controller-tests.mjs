import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom("library");
const {currentOpenedSeriesState} = await import("../dist/esm/library/library-state.js");
const {bindMiningRecommendations} = await import("../dist/esm/library/mining-recommendations-controller.js");
let revision = "first";
let jobs = 0;
globalThis.fetch = async (url, options) => {
    if (url.endsWith("/revision")) return Response.json({revision});
    if (url.endsWith("/mining-recommendations") && options.method === "POST") {
        jobs++;
        return Response.json({job: {id: "mining"}});
    }
    if (url.endsWith("/jobs/mining")) return Response.json({job: {status: "completed", result: {ok: true, revision, groups: []}}});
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
dom.window.close();
console.log("Mining recommendations controller: empty results, reopen and revision invalidation passed");
