import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom("library");

const context = await import("../dist/esm/library/vocabulary-report-controller.js");
const { currentOpenedSeriesState } = await import("../dist/esm/library/library-state.js");
currentOpenedSeriesState.value = { id: 21 };
const total = { known: 1, total: 2, excluded: 0, excludedReasons: {}, bins: [0, 1, 0, 0, 0, 0] };
const point = { date: "2026-12-23T12:30:00Z", source: "a", known: 1, total: 2, complete: 0, cues: 1, episodes: 1 };
const result = {
    history: [point, { ...point, date: "2026-12-22T12:30:00Z", known: 1, total: 4 }],
    total, episodes: [[1, { ...total, title: "Episode 1" }]], revision: "r1",
    unique: [["猫", { known: 1, unknown: 1, total: 4 }], ["犬", { known: 0, unknown: 1 }]]
};
const calls = [];
globalThis.fetch = async url => {
    calls.push(url);
    if (url.endsWith("/revision")) return Response.json({ revision: "r1", lastObservation: point.date });
    if (url.endsWith("/vocabulary-coverage")) return Response.json({ job: { id: "sample" } });
    if (url.endsWith("/jobs/sample")) return Response.json({ job: { status: "completed", result } });
    throw new Error(url);
};
context.bindVocabularyReportController();
document.dispatchEvent(new Event("coverage-tools-opened"));
await new Promise(resolve => setTimeout(resolve, 20));
const output = document.getElementById("vocabularyCoverageOutput");
assert.match(output.textContent, /50.0%/);
assert.match(output.textContent, /Episode 1/);
assert.match(output.querySelector(".coverage-history summary").textContent, /\+25\.00/);
assert.equal(output.querySelectorAll(".coverage-history tr").length, 3);
assert.match(output.textContent, /犬/);
document.dispatchEvent(new Event("coverage-tools-opened"));
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(calls.length, 4);
assert.ok(calls.at(-1).endsWith("/revision"));
console.log("vocabulary report controller tests passed");

dom.window.close();
