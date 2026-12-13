import { installDom } from "./dom-environment.mjs";
import assert from "node:assert/strict";

const dom = installDom("library");
const element = () => document.createElement("input");
const body = document.body;
const context = await import("../dist/esm/library/library-subtitle-controller.js");

const modal = element(), title = element(), subtitle = element(), input = element(), button = element(), results = element();
let queryUsed = "";
const controller = context.createLibrarySubtitleController({
    modal, title, subtitle, searchInput: input, searchButton: button, results,
    getSeries: () => ({ id: 1, title: "Anime" }), translate: (key, params) => params?.number ? `${key}:${params.number}` : key,
    escapeHtml: String, formatBytes: () => "1 KB",
    search: async (_id, query) => {
        queryUsed = query;
        return { response: { ok: true }, data: { results: [{ filename: "Anime 01.srt", sizeBytes: 1024 }] } };
    },
    select: async () => ({ response: { ok: true }, data: {subtitleFileId: 5, subtitleFilename: "Anime 01.srt"} }), refreshSeriesStatus: () => {},
});

const {renderFileRow} = await import("../dist/esm/library/library.js");
const episode = { id: 4, episodeNumber: 1, hasSubtitle: false, hasVideo: true };
const row = renderFileRow(episode);
await controller.open(episode, row);
assert.equal(title.textContent, "findJapaneseSubtitles");
assert.equal(subtitle.textContent, "Anime · episodeLabel:1");
await controller.search();
assert.equal(queryUsed, "Anime");
assert.equal(results.children.length, 1);
results.children[0].click();
await new Promise(resolve => setImmediate(resolve));
assert.equal(episode.hasSubtitle, true);
assert.equal(episode.subtitleFileId, 5);
assert.equal(row.querySelector(".subtitle-file-action").textContent, "changeJpSubs");
assert.equal(row.querySelector(".subtitle-filename").textContent, "Anime 01.srt");
controller.close();
assert.ok(modal.classList.contains("hidden"));

const selections = [];
globalThis.fetch = async (url, options) => {
    assert.ok(String(url).endsWith("/library/episodes/4/subtitles/select"));
    selections.push(JSON.parse(options.body).subtitleFileId);
    return Response.json({ok: true});
};
episode.subtitleFiles.push({id: 6, filename: "Subs/Anime 01.ass"});
const pair = renderFileRow(episode);
pair.querySelector("button.local-subtitle").click();
await new Promise(resolve => setImmediate(resolve));
assert.match(pair.querySelector(".local-subtitle").textContent, /Subs\/Anime 01.ass/);
episode.subtitleFiles.push({id: 7, filename: "Jap/Anime 01.idx"});
const multiple = renderFileRow(episode);
const select = multiple.querySelector("select.local-subtitle");
assert.equal(select.value, "6");
select.value = "7";
select.dispatchEvent(new window.Event("change"));
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(selections, [6, 7]);
assert.equal(multiple.querySelector("select").value, "7");

const library = await import("../dist/esm/library/library.js");
const episodes = [1, 2, 3, 4].map(id => ({
    id, isIgnored: id === 4, hasVideo: true, hasSubtitle: true, videoFilename: "Show " + id + ".mkv",
    subtitleFilename: "Show " + id + ".ass", subtitleFileId: id,
    subtitleFiles: [{id, filename: "Show " + id + ".ass"},
        {id: id + 10, filename: "Jap/Show " + id + ".idx"},
        {id: id + 20, filename: "Rus/Show " + id + ".ass"}]
}));
episodes[2].subtitleFiles.pop();
const batches = [];
globalThis.fetch = async (url, options) => {
    if (String(url).endsWith("/library/series/8")) return Response.json({series: {id: 8, title: "Show"}, episodes});
    assert.ok(String(url).endsWith("/library/series/8/subtitles/select"));
    batches.push(JSON.parse(options.body).subtitleFileIds);
    return Response.json({ok: true});
};
window.scrollTo = () => {};
await library.openSeries(8, false);
const buttons = () => [...document.querySelectorAll(".series-subtitles button")];
assert.equal(buttons().length, 3);
buttons().find(b => b.textContent.includes("Rus") && b.textContent.includes("2/3")).click();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(batches, [[21, 22]]);
assert.deepEqual([...document.querySelectorAll("#fileList .local-subtitle")].map(b => b.value), ["21", "22", ""]);
assert.equal(buttons().find(b => b.textContent.includes("Rus")).getAttribute("aria-pressed"), "true");
buttons().find(b => b.textContent.includes("VobSub")).click();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(batches[1], [11, 12, 13]);

console.log("Library subtitle controller tests passed");

dom.window.close();
