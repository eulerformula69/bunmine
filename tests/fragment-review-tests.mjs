import assert from "node:assert/strict";
import {installDom} from "./dom-environment.mjs";

const dom = installDom();
const {state} = await import("../dist/esm/core/state.js");
const video = document.querySelector("video");
const candidate = {
    id: 1, episode_id: 7,
    snapshot: {kind:"asr-fragment", videoPayload:{videoFileId:5}, selectedWord:"猫",
        combinedText:"猫だよ", trackIndex:"3", targetTime:27, audioStart:24, audioEnd:30}
};
state.currentLibraryVideoFileId = 5;
state.currentLibraryEpisodeId = 7;
let playing = true;
Object.defineProperties(video, {
    paused: {get: () => !playing}, duration: {value:100}, readyState:{value:4}
});
video.pause = () => { playing = false; };
video.play = async () => { playing = true; };
video.currentTime = 83;
let progress;
globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init?.body || "{}");
    if (url.endsWith("/progress")) progress = body;
    if (url.endsWith("/asr-fragment")) {
        assert.equal(body.trackIndex,"3");
        assert.equal(body.recognize,false);
    }
    return new Response(JSON.stringify({candidate,candidates:[candidate],...body,trackIndex:"3"}));
};
const {candidatePanel} = await import("../dist/esm/player/candidate-bindings.js");
const {saveLibraryWatchProgress} = await import("../dist/esm/video/progress.js");
await candidatePanel.refresh();
const tabs = document.querySelector(".subtitle-sidebar-header").nextElementSibling.children;
tabs[1].click();
document.querySelector(".candidate-item").click();
await new Promise(resolve => setTimeout(resolve,30));
assert.equal(video.currentTime,24);
await saveLibraryWatchProgress({force:true});
assert.equal(progress.currentTimeSeconds,83);
tabs[0].click();
assert.equal(video.currentTime,83);
assert.ok(playing);
await saveLibraryWatchProgress({force:true});
assert.equal(progress.currentTimeSeconds,83);
assert.equal(progress.watchedDeltaSeconds,0);
dom.window.close();
