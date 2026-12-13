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
globalThis.ImageData = class {};
globalThis.fetch = async url => new Response(url.endsWith("?part=sub") ? data : index);
const canvas = document.getElementById("vobSub");
const toggle = document.getElementById("vobSubToggle");
const row = toggle.closest(".settings-checkbox-row");
assert.ok(row.closest('[data-settings-page="visuals"]'));
assert.ok(row.hidden);
const video = document.getElementById("video");
let position;
canvas.getContext = () => ({
    clearRect() { position = null; },
    putImageData(_, x, y) { position = [x, y]; }
});
const {setVobSub} = await import("../dist/esm/subtitles/vobsub-overlay.js");
video.currentTime = 3.5;
const {state} = await import("../dist/esm/core/state.js");
const {getSubtitleIndexFromSelection} = await import("../dist/esm/player/selection-model.js");
const {getCleanSelectedText} = await import("../dist/esm/player/ui.js");
const refreshText = setVobSub("/library/file/4", true);
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(position, [2, 4]);
assert.ok(!row.hidden && toggle.checked);
// The bitmap can arrive first while the video is paused.
const lines = () => document.querySelectorAll("#vobSubText .subtitle-overlay-line");
assert.equal(lines().length, 0);
state.subtitles = [
    {start: 1, end: 2, text: "前"},
    {start: 3.17, end: 4.19, text: "電車が\n走る音"}
];
refreshText();
assert.deepEqual([...lines()].map(line => line.textContent), ["電車が", "走る音"]);
const selection = window.getSelection();
selection.setBaseAndExtent(lines()[0].firstChild, 0, lines()[0].firstChild, 2);
video.dispatchEvent(new Event("timeupdate"));
assert.equal(getCleanSelectedText(), "電車");
assert.equal(getSubtitleIndexFromSelection(), 1);
selection.selectAllChildren(lines()[1]);
assert.equal(getSubtitleIndexFromSelection(), 1);
assert.equal(getCleanSelectedText(), "走る音");
toggle.labels[0].click();
assert.equal(lines().length, 0);
assert.ok(canvas.hidden);
toggle.click();
assert.ok(!canvas.hidden);
assert.equal(lines().length, 2);
video.currentTime = 5;
video.dispatchEvent(new Event("seeked"));
assert.equal(position, null);
assert.equal(lines().length, 0);
video.currentTime = 3.5;
state.subtitles = [{start: 3.17, end: 4.19, text: "Unrelated translation"}];
setVobSub("/library/file/5", true, false);
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden && !toggle.checked && !row.hidden);
toggle.click();
assert.ok(!canvas.hidden && toggle.checked);
assert.equal(lines().length, 0);
setVobSub("/library/file/6");
await new Promise(resolve => setImmediate(resolve));
assert.ok(!canvas.hidden && row.hidden);
setVobSub("/library/file/7", true);
setVobSub();
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden && row.hidden);
assert.equal(document.getElementById("vobSubText"), null);
// A dark outline joins the reading and the name into one opaque bitmap.
const {createVobSubTextLayer} = await import("../dist/esm/subtitles/vobsub-text.js");
const controller = new AbortController();
const layer = createVobSubTextLayer(canvas, controller.signal);
const picture = {...cue, width: 120, height: 48, x: 0, y: 0};
const pixels = new Uint8ClampedArray(picture.width * picture.height * 4);
for (let y = 0; y < picture.height; y++) {
    for (let x = 0; x < picture.width; x++) {
        const reading = y >= 2 && y < 15 && x >= 18 && x < 100;
        const name = y >= 18 && y < 46 && x >= 3 && x < 117;
        pixels.set(reading || name ? picture.rgba[1] : [9, 45, 81, 255], (y * picture.width + x) * 4);
    }
}
layer.show(picture, pixels, {text: "（相沢祐一）"}, 2);
const name = lines()[0];
assert.equal(name.textContent, "（相沢祐一）");
assert.ok(parseFloat(name.style.top) >= 15, "selection must start below the reading");
const kanji = [...name.childNodes].find(node => node.textContent === "相沢祐一");
selection.setBaseAndExtent(kanji, 1, kanji, 2);
assert.equal(getCleanSelectedText(), "沢");
assert.equal(getSubtitleIndexFromSelection(), 2);
controller.abort();
dom.window.close();
