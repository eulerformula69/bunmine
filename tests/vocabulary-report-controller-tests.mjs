import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom("library");

const checked = (name, value) => ({ name, value, checked: true });
const root = {
    querySelectorAll(selector) { return selector.includes("reportStatus") ? [checked("reportStatus", "new"), checked("reportStatus", "young")] : [checked("reportSheet", "summary")]; },
    querySelector(selector) { return ["#reportIncludeParticles", "#reportIncludeAuxiliaryForms"].includes(selector) ? { checked: false } : null; }
};
const context = await import("../dist/esm/library/vocabulary-report-controller.js");
const payload = context.buildVocabularyReportPayload(root);
assert.deepEqual(JSON.parse(JSON.stringify(payload)), { statuses: ["new", "young"], includeParticles: false, includeAuxiliaryForms: false, sheets: { summary: true, occurrences: false, statistics: false } });
assert.equal(context.vocabularyReportFilename("attachment; filename=Dungeon_Meshi_vocabulary_report_2026-07-15.xlsx"), "Dungeon_Meshi_vocabulary_report_2026-07-15.xlsx");
assert.equal(context.vocabularyReportFilename("attachment; filename=report.xlsx; filename*=UTF-8''%E8%91%AC%E9%80%81%E3%81%AE%E3%83%95%E3%83%AA%E3%83%BC%E3%83%AC%E3%83%B3_vocabulary_report.xlsx"), "葬送のフリーレン_vocabulary_report.xlsx");
const { currentOpenedSeriesState } = await import("../dist/esm/library/library-state.js");
currentOpenedSeriesState.value = { id: 21 };
const total = { known: 1, total: 2, excluded: 0, excludedReasons: {}, bins: [0, 1, 0, 0, 0, 0] };
const result = {
    total, episodes: [[1, { ...total, title: "Episode 1" }]], revision: "r1",
    unique: [["猫", { known: 1, unknown: 0 }], ["犬", { known: 0, unknown: 1 }]]
};
const calls = [];
globalThis.fetch = async url => {
    calls.push(url);
    if (url.endsWith("/revision")) return Response.json({ revision: "r1" });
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
assert.match(output.textContent, /犬/);
document.dispatchEvent(new Event("coverage-tools-opened"));
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(calls.length, 4);
assert.ok(calls.at(-1).endsWith("/revision"));
console.log("vocabulary report controller tests passed");

dom.window.close();
