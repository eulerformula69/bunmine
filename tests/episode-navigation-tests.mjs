import { installDom } from "./dom-environment.mjs";
const dom = installDom();
import assert from "node:assert/strict";

const elements = Object.fromEntries(
    ["episodeNavigation", "nextEpisodeLink", "allEpisodesLink"].map((id) => [id, document.getElementById(id)])
);
const nextUrl = "/player?serialID=8&episodeId=11&season=2";
const next = { id: 2, hasVideo: true, title: "Episode 11", playerUrl: nextUrl };
let episodes = [{ id: 4, hasVideo: true }, next];
let request = async () => ({ response: { ok: true }, data: { episodes } });
const context = await import("../dist/esm/player/episode-navigation.js");
globalThis.fetch = async (...args) => { const result = await request(...args); return new Response(JSON.stringify(result.data)); };
const playback = { seriesId: 8, episodeId: "4", seriesTitle: "Series" };
await context.updateEpisodeNavigation(playback);
assert.equal(elements.nextEpisodeLink.getAttribute("href"), nextUrl);
assert.equal(elements.nextEpisodeLink.hidden, false);
assert.equal(elements.allEpisodesLink.getAttribute("href"), "/library-page#series=8");
episodes = [{id: 4}, {id: 7, hasVideo: true, isIgnored: true}, next];
await context.updateEpisodeNavigation(playback);
assert.equal(elements.nextEpisodeLink.getAttribute("href"), nextUrl);

await context.updateEpisodeNavigation({ ...playback, episodeId: 2 });
assert.equal(elements.nextEpisodeLink.hidden, true);
assert.equal(elements.episodeNavigation.hidden, false);

episodes = [{ id: 4, hasVideo: true }, { id: 5, hasVideo: false }, { id: 6, hasVideo: true }];
await context.updateEpisodeNavigation(playback);
assert.equal(elements.nextEpisodeLink.hidden, true);
await context.updateEpisodeNavigation({ ...playback, episodeId: 999 });
assert.equal(elements.nextEpisodeLink.hidden, true);

request = async () => { throw new Error("Offline"); };
await context.updateEpisodeNavigation(playback);
assert.equal(elements.episodeNavigation.hidden, false);
assert.equal(elements.nextEpisodeLink.hidden, true);

let resolveRequest;
request = () => new Promise((resolve) => { resolveRequest = resolve; });
const pending = context.updateEpisodeNavigation(playback);
context.resetEpisodeNavigation();
resolveRequest({ response: { ok: true }, data: { episodes: [{ id: 4 }, next] } });
await pending;
assert.equal(elements.episodeNavigation.hidden, true);
assert.equal(elements.nextEpisodeLink.hidden, true);
await context.updateEpisodeNavigation({});
assert.equal(elements.episodeNavigation.hidden, true);
document.documentElement.setAttribute("data-lan", "");
const lanCalls = [];
request = async url => {
    lanCalls.push(new URL(url).pathname);
    return { data: { episodes: [{ id: 4 }, next] } };
};
await context.updateEpisodeNavigation(playback);
const { loadHighlightWordIndexes } = await import("../dist/esm/highlighter/word-index-sync.js");
await loadHighlightWordIndexes({ force: true });
assert.deepEqual(lanCalls, ["/library/series/8"]);
assert.equal(elements.nextEpisodeLink.hidden, false);
console.log("Episode navigation tests passed");

dom.window.close();
