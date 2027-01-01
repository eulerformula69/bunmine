import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom();
const { findSubtitleIndexForOffset: step, findSubtitleIndexForPlaybackTime: restore } =
    await import("../dist/esm/subtitles/navigation.js");
const { seekBySubtitle } = await import("../dist/esm/subtitles/subtitles-sidebar.js");
const { goToPreviousSubtitle, goToNextSubtitle, getCurrentSubtitleIndexForNavigation } =
    await import("../dist/esm/subtitles/sidebar-actions.js");
const { bindPlayerHotkeys } = await import("../dist/esm/player/hotkeys.js");
const { state } = await import("../dist/esm/core/state.js");
const { video } = await import("../dist/esm/core/dom.js");

// The opening/ending are appended as blocks, not interleaved into the dialogue.
// Equal starts and near-simultaneous cues remain one step, without losing the source array index.
const cues = [
    {start: 470, end: 474, text: "line A"},
    {start: 595, end: 597, text: "line B"},
    {start: 610, end: 614, text: "line C"},
    {start: 930, end: 935, text: "line D"},
    {start: 8, end: 12, text: "opening A"},
    {start: 79, end: 82, text: "opening B"},
    {start: 595.01, end: 597.5, text: "overlap"},
    {start: 595, end: 597, text: "parallel"},
    {start: 900, end: 904, text: "ending"},
];
const original = cues.slice();
assert.equal(step(cues, 600, -1), 1);
assert.equal(step(cues, 600, 1), 2);
assert.equal(step(cues, 595.05, -1), 0);
assert.equal(step(cues, 79.05, 1), 0);
assert.equal(step(cues, 0, -1), 4);
assert.equal(step(cues, 1200, 1), 3);
assert.equal(step(cues, 1200, -1), 3);
assert.equal(restore(cues, 598, 2), 1);
assert.equal(restore(cues, 880, -2), 8);
assert.equal(restore(cues, 940, 0), -1);
assert.deepEqual(cues, original);

state.subtitles = cues;
state.globalSubDelay = 4;
state.lastClickedSubtitleIdx = 4;
let globalSeeks = 0;
video.addEventListener("global-seek", () => globalSeeks++);
const { seekBySeconds } = await import("../dist/esm/player/ui.js");
const feedback = document.getElementById("seekFeedback");
state.currentLang = "ru";
bindPlayerHotkeys({seekBySubtitle, seekBySeconds, adjustVolume() {}, toggleFullscreen() {}, stepFrame() {},
    togglePlayback() {}, replaySubtitle() {}, focusSearch() {}, toggleSubtitles() {}});
const press = (code) => document.dispatchEvent(new dom.window.KeyboardEvent("keydown", {
    code, bubbles: true, cancelable: true,
}));

video.currentTime = 600;
press("ArrowLeft");
assert.equal(video.currentTime, 599.05);
assert.equal(feedback.textContent.trim(), "К началу");
assert.equal(state.lastClickedSubtitleIdx, 1);
press("ArrowLeft");
assert.equal(video.currentTime, 474.05);
assert.equal(feedback.textContent.trim(), "−1 реплика");
press("ArrowRight");
assert.equal(video.currentTime, 599.05);
assert.equal(globalSeeks, 3);

state.globalSubDelay = -3;
video.currentTime = 596;
goToNextSubtitle();  // In the gap, do not skip the next line.
assert.equal(video.currentTime, 607.01);
goToPreviousSubtitle();
assert.equal(video.currentTime, 592.01);
video.currentTime = 593;
goToPreviousSubtitle();  // Sidebar Previous steps out of the active line.
assert.equal(video.currentTime, 467.01);
video.currentTime = 1100;
assert.equal(getCurrentSubtitleIndexForNavigation(), 3);
assert.equal(globalSeeks, 6);
Object.defineProperty(video, "duration", { configurable: true, value: 1200 });
video.currentTime = 100;
seekBySeconds(5);
seekBySeconds(5);
assert.equal(feedback.hidden, false);
assert.equal(feedback.textContent.trim(), "+10 с");
seekBySeconds(-5);
assert.equal(feedback.textContent.trim(), "−5 с");
press("ArrowRight");
press("ArrowRight");
assert.equal(feedback.textContent.trim(), "+2 реплики");
await new Promise(resolve => setTimeout(resolve, 1000));
assert.equal(feedback.hidden, true);
dom.window.close();
console.log("Chronological subtitle navigation tests passed");
