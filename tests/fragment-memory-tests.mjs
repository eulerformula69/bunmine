import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom();
const { state } = await import("../dist/esm/core/state.js");
const { matches, fragmentMemory } = await import("../dist/esm/player/fragment-memory.js");

state.currentVideoFile = "first.mp4";
const data = {
    start: 5.023, end: 13.023, trackIndex: "3", sourceVersion: "fileA",
    modelVersion: "modelA", language: "ja", model: "model"
};
const memory = fragmentMemory();
memory.remember(data, "result", "asr", false);
assert(matches(memory.last(), data));
const changes = {
    start: 5.024, end: 13.024, sourceVersion: "B", modelVersion: "B", language: "en", trackIndex: "4"
};
for (const [field, value] of Object.entries(changes)) {
    assert(!matches(memory.last(), { ...data, [field]: value }), field);
}

memory.remember(data, "edit", "edited", true);
const reloaded = fragmentMemory();
assert(!reloaded.last());
assert(matches(reloaded.draft(), { ...data, modelVersion: "modelB" }));
assert(!matches(reloaded.draft(), { ...data, sourceVersion: "B" }));
state.currentVideoFile = "other.mp4";
assert(!reloaded.draft());

state.currentVideoFile = "first.mp4";
reloaded.remember({ ...data, start: 6 }, "other", "manual", true);
assert.equal(window.sessionStorage.length, 1);
reloaded.undo();
assert.equal(reloaded.draft().text, "edit");
reloaded.clear();
assert.equal(window.sessionStorage.length, 0);

Object.defineProperty(window, "sessionStorage", {
    get() { throw new Error("blocked"); }
});
const fallback = fragmentMemory();
fallback.remember(data, "offline", "manual", true);
assert.equal(fallback.draft().text, "offline");
dom.window.close();
console.log("Draft recovery and fragment identity checks passed");
