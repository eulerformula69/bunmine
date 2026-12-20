import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom();
const requests = [];
const rec = {
    id: "one", episodeId: 7, trackId: 12, targetId: "覚悟", word: "覚悟", reading: "かくご",
    start: 5, end: 8, anchorStart: 5, anchorEnd: 8, unknownCount: 1, seriesCount: 8,
    Q: 90, score: 88, reasons: ["i_plus_1", "complete_predicate"],
};
globalThis.fetch = async (url, options) => {
    requests.push({url, options});
    if (url === "/player-settings") return Response.json({settings: {miningHintsEnabled: true}});
    if (url.includes("/mining-recommendations")) return Response.json({recommendations: [rec]});
    return Response.json({ok: true, candidates: []});
};
const {state} = await import("../dist/esm/core/state.js");
const {video} = await import("../dist/esm/core/dom.js");
const machine = await import("../dist/esm/core/machine-settings.js");
const settings = await import("../dist/esm/player/settings.js");
const $ = id => document.getElementById(id);
const wait = () => new Promise(resolve => setTimeout(resolve, 20));
state.currentLibraryEpisodeId = 7;
state.currentLibrarySubtitleFileId = 12;
state.globalSubDelay = 1;
video.currentTime = 6.5;
await machine.initializeMachineSettings();
settings.loadSettings();
state.globalSubDelay = 1;
await wait();
let hint = $("miningRecommendationHint");
assert.equal($("miningHintsEnabled").checked, true);
assert.equal($("miningModeToggle"), null);
assert.equal(hint.parentElement, $("mpToastContainer"));
assert.equal(hint.classList.contains("mp-toast-action"), true);
assert.match(hint.textContent, /覚悟/);
assert.match(hint.textContent, /8×/);
assert.match(hint.textContent, /88\/100/);
const {showToast} = await import("../dist/esm/core/notifications.js");
const otherToast = showToast("Another message", "info", 0);
assert.equal(otherToast.parentElement, hint.parentElement);
assert.equal(hint.nextElementSibling, otherToast);
const actions = hint.querySelectorAll(".mp-toast-action-button");
assert.equal(actions.length, 4, "mining hint includes the name exclusion action");
actions[actions.length - 1].click();
video.dispatchEvent(new Event("timeupdate"));
assert.equal($("miningRecommendationHint"), null);
$("miningHintsEnabled").checked = false;
$("miningHintsEnabled").dispatchEvent(new Event("change"));
await wait();
assert.equal($("miningRecommendationHint"), null);
assert.deepEqual(JSON.parse(requests.find(call => call.options?.method === "PATCH").options.body), {miningHintsEnabled: false});
$("miningHintsEnabled").checked = true;
$("miningHintsEnabled").dispatchEvent(new Event("change"));
await wait();
assert.equal($("miningHintsEnabled").checked, true);
hint = $("miningRecommendationHint");
assert.ok(hint);
state.currentLibrarySubtitleFileId = 99;
video.dispatchEvent(new Event("timeupdate"));
await wait();
assert.equal($("miningRecommendationHint"), null, "different subtitle track cannot show an old hint");
clearTimeout(settings.settingsAutosaveTimerState.value);
dom.window.close();
console.log("Mining hints: restored setting, dismissal, timing, toggle persistence and track changes passed");
