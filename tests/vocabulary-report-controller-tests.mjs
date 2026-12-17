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
const particleUnit = { surface: "は", lemma: "は", reading: "ハ", pos: "助詞", start: 0, end: 1, role: "particle", content: false };
const nounUnit = { surface: "猫", lemma: "猫", reading: "ネコ", pos: "名詞", start: 0, end: 1, role: "lexical", content: true };
const testCues = [
    { episodeId: 1, episode: "Ep 1", sentence: "♪", tokens: [] },
    { episodeId: 1, episode: "Ep 1", sentence: "猫", tokens: [] },
    { episodeId: 1, episode: "Ep 1", sentence: "は", tokens: [particleUnit] },
    { episodeId: 1, episode: "Ep 1", sentence: "猫", tokens: [nounUnit] }
];
const words = new Map([["猫", { status: "mature" }]]);
const coverage = context.calculateVocabularyCoverage(testCues, words);
assert.equal(coverage.total.excluded, 3);
assert.deepEqual(coverage.total.excludedReasons, { noJapaneseText: 1, incompleteAnalysis: 1, noEligibleUnits: 1 });
assert.equal(coverage.episodes.get(1).excluded, 3);
assert.deepEqual(coverage.episodes.get(1).excludedReasons, { noJapaneseText: 1, incompleteAnalysis: 1, noEligibleUnits: 1 });
assert.equal(context.diagnoseVocabularyCoverageCue(testCues[0], words).reason, "noJapaneseText");
assert.equal(context.diagnoseVocabularyCoverageCue(testCues[1], words).reason, "incompleteAnalysis");
assert.equal(context.diagnoseVocabularyCoverageCue(testCues[2], words).reason, "noEligibleUnits");
assert.deepEqual(context.diagnoseVocabularyCoverageCue(testCues[3], words), { included: true, known: 1, unknown: 0 });
console.log("vocabulary report controller tests passed");

dom.window.close();
