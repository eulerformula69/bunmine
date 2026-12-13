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
setVobSub("/library/file/4", true);
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(position, [2, 4]);
assert.ok(!row.hidden && toggle.checked);
toggle.labels[0].click();
assert.ok(canvas.hidden);
toggle.click();
assert.ok(!canvas.hidden);
video.currentTime = 5;
video.dispatchEvent(new Event("seeked"));
assert.equal(position, null);
setVobSub("/library/file/5", true, false);
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden && !toggle.checked && !row.hidden);
toggle.click();
assert.ok(!canvas.hidden && toggle.checked);
setVobSub("/library/file/6");
await new Promise(resolve => setImmediate(resolve));
assert.ok(!canvas.hidden && row.hidden);
setVobSub("/library/file/7", true);
setVobSub();
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden && row.hidden);
dom.window.close();
