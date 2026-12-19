import assert from "node:assert/strict";
import {installDom} from "./dom-environment.mjs";
import {parseVobSub, decodeVobSub} from "../dist/esm/subtitles/vobsub.js";

const index = `# VobSub index file, v7
size: 8x8
palette: 000000, ffffff, ff0000, 000000, 000000, 000000, 000000, 000000, 000000, 000000, 000000, 000000, 000000, 000000, 000000, 000000
id: en, index: 0
timestamp: 00:00:00:000, filepos: 000001000
id: ja, index: 1
timestamp: 00:00:03:170, filepos: 000000000`;

// A two-row subpicture, white above translucent red, split across two sectors.
const packet = [
    0, 36, 0, 6, 0x90, 0xa0,
    0, 0, 0, 30, 1, 3, 0x32, 0x10, 4, 0x08, 0xf0,
    5, 0, 0x20, 3, 0, 0x40, 5, 6, 0, 4, 0, 5, 255,
    0, 90, 0, 30, 2, 255
];
const data = new Uint8Array(4096);
for (const offset of [0, 2048]) {
    const part = offset ? packet.slice(5) : packet.slice(0, 5);
    data.set([0, 0, 1, 0xba], offset);
    data.set([0, 0, 1, 0xbd, 0, part.length + 4, 128, 0, 0, 0x21, ...part], offset + 14);
}
const track = parseVobSub(index, data);
assert.equal(track.cues.length, 1);
const [cue] = track.cues;
assert.deepEqual([cue.start, cue.x, cue.y], [3.17, 2, 4]);
assert.ok(Math.abs(cue.end - 4.194) < 0.00001);
assert.deepEqual([...decodeVobSub(cue)], [
    255, 255, 255, 255, 255, 255, 255, 255,
    255, 0, 0, 136, 255, 0, 0, 136
]);
assert.throws(() => parseVobSub(index, data.slice(0, 2048)));

const dom = installDom();
globalThis.AbortController = window.AbortController;
globalThis.ImageData = class {
    constructor(data) { this.data = data; }
};
globalThis.fetch = async url => new Response(url.endsWith("?part=sub") ? data : index);
const canvas = document.getElementById("vobSub");
assert.equal(document.getElementById("originalSubtitleStyle"), null);
const video = document.getElementById("video");
let position;
let rendered;
canvas.getContext = () => ({
    clearRect() { position = null; rendered = null; },
    putImageData(image, x, y) { position = [x, y]; rendered = image.data; }
});
const {setVobSub} = await import("../dist/esm/subtitles/vobsub-overlay.js");
video.currentTime = 3.5;
const {state} = await import("../dist/esm/core/state.js");
const {getSubtitleIndexFromSelection} = await import("../dist/esm/player/selection-model.js");
const {getCleanSelectedText} = await import("../dist/esm/player/ui.js");
const tick = () => new Promise(resolve => setImmediate(resolve));
const originalFetch = globalThis.fetch;
const playerText = document.getElementById("subtitleOverlay");
const annotations = document.getElementById("subtitleAnnotationsVisible");
const {rerenderCurrentSubtitleWithAnkiHighlighter: repaint} = await import("../dist/esm/highlighter/anki-highlighter.js");
const ready = setVobSub("/library/file/4", true);
await tick();
assert.ok(canvas.hidden);
assert.equal(rendered, undefined);
state.subtitles = [{start: 3.17, end: 4.19, text: "（名雪） う…ん？"}];
document.getElementById("subtitleComprehensionMinimum").value = "i+0";
ready(true);
await tick();
assert.equal(playerText.textContent, "（名雪） う…ん？");
assert.ok(canvas.hidden);
const anchor = playerText.firstChild;
assert.equal(parseFloat(anchor.style.left), (cue.x + cue.width / 2) / track.width * 100);
assert.equal(parseFloat(anchor.style.top), (cue.y + cue.height / 2) / track.height * 100);
annotations.checked = false;
repaint();
assert.equal(playerText.textContent, "う…ん？");
const selection = window.getSelection();
selection.selectAllChildren(playerText.querySelector(".subtitle-overlay-line"));
assert.equal(getCleanSelectedText(), "う…ん？");
assert.equal(getSubtitleIndexFromSelection(), 0);
state.subtitles[0].text = "（足音）";
repaint();
video.dispatchEvent(new Event("timeupdate"));
assert.equal(playerText.textContent, "");
assert.ok(canvas.hidden);
assert.equal(rendered, undefined);
annotations.checked = true;
const {loadSubtitleTracks} = await import("../dist/esm/subtitles/playback-tracks.js");
await loadSubtitleTracks({vobSubUrl: "/library/file/6"});
await new Promise(resolve => setImmediate(resolve));
assert.ok(!canvas.hidden);
assert.deepEqual(rendered, decodeVobSub(cue));
let finishText;
const pendingText = new Promise(resolve => { finishText = resolve; });
globalThis.fetch = url => url.endsWith("/failed.srt") ? pendingText : originalFetch(url);
const mixed = loadSubtitleTracks({
    subtitleUrl: "/failed.srt", vobSubUrl: "/library/file/6", preferVobSub: true
});
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden);
finishText(new Response("", {status: 503}));
await assert.rejects(mixed, /503/);
await tick();
assert.ok(!canvas.hidden);
globalThis.fetch = originalFetch;
setVobSub("/library/file/7", true);
setVobSub();
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden);
assert.equal(document.getElementById("vobSubText"), null);

// A shorter caption starts inside a longer one. Its end must reveal the first again.
const pair = new Uint8Array(8192);
pair.set(data);
pair.set(data, 4096);
const second = 4096 + 2048 + 24 - 5;
pair.set([0, 0x60, 7, 0, 0x10, 2], second + 18);
pair[second + 31] = 30;
const pairIndex = index + "\ntimestamp: 00:00:03:400, filepos: 000001000";
globalThis.fetch = async url => new Response(url.endsWith("?part=sub") ? pair : pairIndex);
const painted = [];
canvas.getContext = () => ({
    clearRect() { painted.length = 0; },
    putImageData(_, x, y) { painted.push([x, y]); },
    drawImage(_, x, y) { painted.push([x, y]); }
});
const proto = window.HTMLCanvasElement.prototype;
const originalContext = proto.getContext;
proto.getContext = () => ({putImageData() {}});
state.subtitles = [];
video.currentTime = 3.2;
setVobSub("/library/file/8");
await tick();
assert.deepEqual(painted, [[2, 4]]);
function seek(time) {
    video.currentTime = time;
    video.dispatchEvent(new Event("seeked"));
}
seek(3.5);
assert.deepEqual(painted, [[2, 4], [6, 1]]);
seek(3.8);
assert.deepEqual(painted, [[2, 4]]);
seek(5);
assert.deepEqual(painted, []);
assert.ok(canvas.hidden);

// A missing second caption must not paint over the transcribed first one.
state.subtitles = [{start: 3.17, end: 4.19, text: "前"}];
seek(3.5);
setVobSub("/library/file/8", true)(true);
await tick();
assert.equal(playerText.textContent, "前");
assert.deepEqual(painted, [[6, 1]]);
seek(3.8);
assert.ok(canvas.hidden);
setVobSub();
// Two small ink rows, one blank row and six full-height base rows.
const {extractReadings} = await import("../dist/esm/subtitles/vobsub-readings.js");
const readingPicture = {...cue, width: 8, height: 9, fields: [0, 5],
    packet: new DataView(Uint8Array.from([33, 32, 33, 33, 33, 33, 33, 33, 33]).buffer)};
const spoken = "（名） あ";
const readings = extractReadings(readingPicture, "名", false);
assert.deepEqual(readings.map(r => r.word), ["名"]);
assert.deepEqual(extractReadings(cue, "名", false), []);
assert.deepEqual(extractReadings({...readingPicture, fields: [100, 200]}, "名", false), []);
state.subtitles = [{start: 3, end: 4, text: spoken,
    readings: () => [{...readings[0], offset: 1}]}];
annotations.checked = true;
const {prefetchJapaneseAnalysis} = await import("../dist/esm/japanese/backend-analysis.js");
globalThis.fetch = async () => Response.json({items: [{text: spoken, spans: [],
    tokens: [{surface: "名", reading: "ナ", start: 1, end: 2, content: true}]}]});
await prefetchJapaneseAnalysis([spoken]);
repaint();
assert.equal(playerText.querySelector("ruby"), null, "Incomplete morphology must hide readings");
globalThis.fetch = async () => Response.json({items: [{text: spoken, tokens: [
    {surface: "名", reading: "ナ", start: 1, end: 2, role: "lexical"},
    {surface: "あ", reading: "ア", start: 4, end: 5, role: "interjection"}
]}]});
await prefetchJapaneseAnalysis([spoken]);
repaint();
assert.equal(playerText.querySelector("ruby").textContent, "名");
assert.equal(playerText.querySelector("ruby rt").dataset.reading, "な");
assert.equal(playerText.querySelector("canvas"), null);
selection.selectAllChildren(playerText.querySelector(".subtitle-overlay-line"));
assert.equal(getCleanSelectedText(), spoken);
annotations.checked = false;
repaint();
assert.equal(playerText.textContent, "あ");
assert.equal(playerText.querySelector("ruby"), null);
const { attachReadings } = await import("../dist/esm/subtitles/readings.js");
const repeated = "😀食べた 食べた";
globalThis.fetch = async () => Response.json({ items: [{ text: repeated, tokens: [2, 6].flatMap(start => [
    { surface: "食べ", reading: "タベ", start, end: start + 2, role: "lexical" },
    { surface: "た", reading: "タ", start: start + 2, end: start + 3, role: "auxiliary" }
]) }] });
await prefetchJapaneseAnalysis([repeated]);
const line = document.createElement("div");
line.textContent = repeated;
attachReadings(line, { text: repeated, readings: () => [2, 6].map(offset => ({ word: "食", offset })) }, repeated);
assert.equal(line.textContent, repeated);
assert.deepEqual([...line.querySelectorAll("rt")].map(rt => rt.dataset.reading), ["た", "た"]);
proto.getContext = originalContext;

const {matchBitmapText} = await import("../dist/esm/subtitles/bitmap-playback.js");
const simultaneous = parseVobSub(pairIndex.replace("03:400", "03:170"), pair).cues;
assert.deepEqual(matchBitmapText(simultaneous, [
    {start: 3.17, end: 3.51, text: "短い"},
    {start: 3.17, end: 4.19, text: "長い"}
]), [1, 0]);

console.log("VobSub decoding, layout and fallback tests passed");
dom.window.close();
