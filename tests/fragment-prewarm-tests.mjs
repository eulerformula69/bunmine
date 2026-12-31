import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom();
const { video } = await import("../dist/esm/core/dom.js");
const { state } = await import("../dist/esm/core/state.js");
const { loadSubtitleTracks, sourceWithoutExternalSubtitles } = await import("../dist/esm/subtitles/playback-tracks.js");
const { bindFragmentPrewarm } = await import("../dist/esm/player/fragment-prewarm.js");
const { fetchFragment } = await import("../dist/esm/player/fragment-api.js");

let paused = true, visible = true, mediaError = null, native = [], now = Date.now();
Object.defineProperties(video, {
    paused: {get: () => paused}, currentSrc: {get: () => video.src}, readyState: {value: 4},
    error: {get: () => mediaError}, textTracks: {get: () => native},
});
Object.defineProperty(document, "visibilityState", {get: () => visible ? "visible" : "hidden"});
const oldNow = Date.now;
Date.now = () => now;
const tick = () => video.dispatchEvent(new Event("timeupdate"));
const flush = () => new Promise(resolve => setImmediate(resolve));
const warms = [];
let warmReply = () => Response.json({ready: true, sourceVersion: "v1"});
let textReply = () => new Response("", {status: 404});
let manual = 0;
globalThis.fetch = async (url, opts) => {
    if (url.endsWith("/asr-prewarm")) {
        warms.push(JSON.parse(opts.body)); return warmReply();
    }
    if (url.endsWith("/asr-fragment")) {
        manual++;
        const req = JSON.parse(opts.body);
        return Response.json({...req, trackIndex: "0", model: "test", text: "manual", modelVersion: "model"});
    }
    return textReply();
};
const open = (id) => {
    state.currentLibraryVideoFileId = id;
    video.src = "/library/file/" + id;
};
bindFragmentPrewarm(video, sourceWithoutExternalSubtitles);
try {
    open(1);
    paused = false;
    tick(); assert.equal(warms.length, 0, "source discovery not complete");
    let finish;
    textReply = () => new Promise(resolve => {finish = resolve;});
    const pending = loadSubtitleTracks({subtitleUrl: "/slow.srt"});
    tick(); assert.equal(warms.length, 0, "pending subtitle fetch");
    finish(new Response("", {status: 404}));
    await assert.rejects(pending);
    tick(); assert.equal(warms.length, 0, "broken sidecar is not evidence of absence");
    await loadSubtitleTracks({vobSubUrl: "/library/file/4"});
    tick(); assert.equal(warms.length, 0, "bitmap captions");
    await loadSubtitleTracks({subtitleFileId: 99});
    tick(); assert.equal(warms.length, 0, "known but unselected file");

    // W remains a normal explicit request even while speculative loading is suppressed.
    assert.equal((await fetchFragment(0, 1, true, new AbortController().signal)).text, "manual");
    assert.equal(manual, 1);
    open(2);
    paused = true;
    await loadSubtitleTracks({});
    tick(); assert.equal(warms.length, 0, "paused");
    visible = false; paused = false;
    tick(); assert.equal(warms.length, 0, "hidden tab");
    visible = true;
    native = [{kind: "subtitles", mode: "disabled"}];
    tick(); assert.equal(warms.length, 0, "hidden in-band subtitles");
    native = [];
    mediaError = {code: 4};
    tick(); assert.equal(warms.length, 0, "unplayable media");
    mediaError = null;
    let completeWarm;
    warmReply = () => new Promise(resolve => {completeWarm = resolve;});
    video.dispatchEvent(new Event("playing"));
    tick(); tick(); assert.deepEqual(warms, [{videoFileId: 2}]);
    completeWarm(Response.json({ready: true, sourceVersion: "v1"})); await flush();
    for (let i=0; i<10; i++) tick();
    assert.equal(warms.length, 1, "keep watching does not hammer the server");
    now += 60_001;
    paused = true; tick(); assert.equal(warms.length, 1, "pause stops renewals");
    paused = false; visible = false; tick(); assert.equal(warms.length, 1);
    visible = true; tick();
    assert.deepEqual(warms.at(-1), {videoFileId: 2, sourceVersion: "v1"});
    // Late result from episode 2 must not arm a lease for episode 3.
    open(3); tick();
    textReply = () => new Response("", {status: 404});
    await loadSubtitleTracks({subtitleUrl: "/broken.srt"}).catch(() => {});
    completeWarm(Response.json({ready: true, sourceVersion: "v1"})); await flush();
    now += 600_000; tick(); assert.equal(warms.length, 2);
    open(4);
    warmReply = () => Response.json({ready: false, sourceVersion: "v2"});
    await loadSubtitleTracks({});
    await flush();
    now += 600_000; tick(); assert.equal(warms.length, 3, "server-discovered subtitle blocks retries");
    open(5);
    warmReply = () => new Response("", {status: 503});
    await loadSubtitleTracks({});
    await flush(); now += 600_000; tick();
    assert.equal(warms.length, 4, "failed speculative load does not repeatedly allocate");
    assert.equal((await fetchFragment(1, 2, true, new AbortController().signal)).text, "manual");
    assert.equal(manual, 2);
} finally {
    Date.now = oldNow;
    dom.window.close();
}
console.log("Selective background ASR lifecycle passed (real player track loader + fragment request)");
