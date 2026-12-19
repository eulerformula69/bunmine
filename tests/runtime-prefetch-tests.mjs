import assert from "node:assert/strict";

const context = await import("../dist/esm/player/runtime-prefetch.js");

const state = {
    runtimePrefetchAllRunId: 0,
    runtimePrefetchAllInProgress: false,
    runtimeHighlightPrefetchReady: false,
    runtimePrefetchWindowStart: -1,
    runtimePrefetchWindowEnd: -1,
    runtimeNextPrefetchStart: 0,
};
const subtitles = [{ text: "猫" }, { text: "犬" }];
const requested = [];
let rerenders = 0;
const controller = context.createRuntimePrefetchController({
    state,
    getSubtitles: () => subtitles,
    getCurrentSubtitle: () => ({ text: "missing reference" }),
    loadWordIndexes: async () => {},
    collectCandidates: (text) => [text, "known"],
    hasStatus: (candidate) => candidate === "known",
    ensureStatuses: async (candidates) => requested.push(...candidates),
    rerender: () => { rerenders += 1; },
    delay: async () => {},
});

await controller.prefetch();
assert.deepEqual(requested, ["猫", "犬"]);
assert.equal(state.runtimePrefetchWindowStart, 0);
assert.equal(state.runtimePrefetchWindowEnd, 1);
assert.equal(state.runtimeNextPrefetchStart, 2);
assert.equal(state.runtimePrefetchAllInProgress, false);
assert.equal(state.runtimeHighlightPrefetchReady, true);
assert.equal(rerenders, 1);

console.log("Runtime prefetch tests passed");

let current = subtitles;
let resume;
let paints = 0;
const switching = context.createRuntimePrefetchController({
    state, getSubtitles: () => current, getCurrentSubtitle: () => current[0],
    loadWordIndexes: async () => {},
    analyzeTexts: async (_, __, priority) => {
        if (priority === "background") await new Promise(resolve => { resume = resolve; });
    },
    collectCandidates: () => [], hasStatus: () => false, ensureStatuses: async () => {},
    rerender: () => { paints++; },
});
await switching.prefetch();
assert.equal(paints, 1);
current = [{ text: "別" }];
state.runtimePrefetchAllRunId++;
resume();
await new Promise(resolve => setTimeout(resolve, 0));
assert.equal(paints, 1, "Late episode analysis cannot repaint the new track");
