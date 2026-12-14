import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom();
const {video} = await import("../dist/esm/core/dom.js");
const context = await import("../dist/esm/video/playback-restore.js");
let ready = 0;
Object.defineProperty(video,"readyState",{get:()=>ready});
Object.defineProperty(video,"duration",{value:120});
globalThis.fetch = async () => new Response(JSON.stringify({episodes:[]}));
let resolveSubtitle;
const subtitlePending = new Promise(resolve => {resolveSubtitle = resolve;});
globalThis.fetch = async url => url.endsWith("/library/file/12")
    ? subtitlePending
    : Response.json({episodes: []});
const loading = context.loadLibraryEpisodePlayback({
    episodeId: 7,
    videoFileId: 11,
    subtitleFileId: 12,
    videoUrl: "/library/file/11",
    subtitleUrl: "/library/file/12",
    currentTimeSeconds: 45,
    seriesTitle: "Show",
    episodeTitle: "Episode 1",
});

assert.equal(video.currentTime, 0);


ready = 1;
video.dispatchEvent(new Event("loadedmetadata"));
assert.equal(video.currentTime, 45, "resume time must not wait for subtitle loading");

const {loadSubtitleTracks} = await import("../dist/esm/subtitles/playback-tracks.js");
const {state} = await import("../dist/esm/core/state.js");
globalThis.VTTCue = window.VTTCue = class extends window.EventTarget {
    constructor(startTime, endTime, text) {
        super();
        Object.assign(this, {startTime, endTime, text, id: ""});
    }
};
globalThis.MediaCaptions = await import("media-captions");
const file = new File(["1\n00:00:01,000 --> 00:00:03,000\nNew"], "local.srt");
await loadSubtitleTracks(file);
await loadSubtitleTracks(file);
resolveSubtitle(new Response("1\n00:00:01,000 --> 00:00:03,000\nOld"));
await loading;
assert.deepEqual(state.subtitles.map(cue => cue.text), ["New"]);

const style = document.getElementById("originalSubtitleStyle");
assert.equal(style.checked, false);
style.checked = true;
await loadSubtitleTracks({preferVobSub: false});
assert.equal(style.checked, true);
style.checked = false;
await loadSubtitleTracks({preferVobSub: true});
assert.equal(style.checked, false);

const playerUrl = "/player?serialID=23&episodeId=11&season=2";
const playback = {
    episodeId: 303,
    playerUrl,
    videoUrl: "/library/file/11",
    currentTimeSeconds: 60,
    seriesTitle: "Show",
    episodeTitle: "Episode 11",
};
for (const [url, playbackPath] of [
    [playerUrl, "/library/series/23/playback?episodeId=11&season=2"],
    ["/player?episodeId=303", "/library/episodes/303/playback"],
]) {
    window.history.replaceState(null, "", url);
    globalThis.fetch = async (target) => {
        assert.equal(new URL(target).pathname + new URL(target).search, playbackPath);
        return Response.json(playback);
    };
    assert.equal(await context.loadLibraryEpisodeFromUrl(), true);
    assert.equal(window.location.pathname + window.location.search, playerUrl);
    assert.equal(video.currentTime, 60);
}

console.log("playback restore tests passed");

dom.window.close();
