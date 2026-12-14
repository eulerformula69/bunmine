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
const toggle = document.getElementById("originalSubtitleStyle");
const row = toggle.closest(".settings-checkbox-row");
assert.ok(row.closest('[data-settings-page="visuals"]'));
assert.ok(!row.hidden);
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
toggle.checked = true;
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
const badge = document.getElementById("comprehensionLevelBadge");
const minimum = document.getElementById("subtitleComprehensionMinimum");
const enabled = document.getElementById("subtitleHighlightEnabled");
const color = document.getElementById("highlightColorMature");
const {ankiRuntimeWordStatusMap} = await import("../dist/esm/highlighter/word-status-store.js");
const {rerenderCurrentSubtitleWithAnkiHighlighter: repaint} = await import("../dist/esm/highlighter/anki-highlighter.js");
const {prefetchJapaneseAnalysis} = await import("../dist/esm/japanese/backend-analysis.js");
assert.equal(badge.textContent, "");
const originalFetch = globalThis.fetch;
const phrase = state.subtitles[1].text;
const tokens = [{start: 0, end: 2, surface: "電車"}, {start: 4, end: 7, surface: "走る音"}];
const spans = tokens.map(token => ({...token, candidates: [token.surface]}));
globalThis.fetch = async () => Response.json({items: [{text: phrase, tokens, spans}]});
await prefetchJapaneseAnalysis([phrase]);
globalThis.fetch = originalFetch;
ankiRuntimeWordStatusMap.set("電車", {status: "mature"});
color.value = "#123456";
repaint();
assert.equal(badge.textContent, "i+1");
assert.deepEqual([...rendered.slice(0, 4)], [18, 52, 86, 255]);
assert.deepEqual(rendered.slice(4), decodeVobSub(cue).slice(4));
assert.equal(getCleanSelectedText(), "走る音");
color.value = "#fedcba";
repaint();
assert.deepEqual([...rendered.slice(0, 4)], [254, 220, 186, 255]);
enabled.checked = false;
repaint();
assert.deepEqual(rendered, decodeVobSub(cue));
minimum.value = "i+2";
repaint();
assert.equal(rendered, null);
assert.equal(lines().length, 0);
assert.equal(badge.textContent, "i+1");
ankiRuntimeWordStatusMap.clear();
repaint();
assert.equal(badge.textContent, "i+2");
assert.deepEqual(rendered, decodeVobSub(cue));
assert.equal(lines().length, 2);
enabled.checked = true;
minimum.value = "i+1";
toggle.labels[0].click();
assert.equal(lines().length, 0);
assert.ok(canvas.hidden);
assert.equal(document.getElementById("subtitleOverlay").textContent, phrase);
toggle.click();
assert.ok(!canvas.hidden);
assert.equal(lines().length, 2);
// Changing the annotation setting while paused must replace the actual pixels too.
const annotations = document.getElementById("subtitleAnnotationsVisible");
const playerText = document.getElementById("subtitleOverlay");
minimum.value = "i+0";
state.subtitles[1].text = "（名雪） う…ん？";
annotations.checked = false;
repaint();
assert.equal(rendered, null);
assert.equal(lines().length, 0);
assert.equal(playerText.textContent, "う…ん？");
const anchor = playerText.firstChild;
assert.equal(parseFloat(anchor.style.left), (cue.x + cue.width / 2) / canvas.width * 100);
assert.equal(parseFloat(anchor.style.top), (cue.y + cue.height / 2) / canvas.height * 100);
assert.equal(anchor.style.getPropertyValue("--anchor-x"), "-50%");
assert.equal(anchor.style.getPropertyValue("--anchor-y"), "-50%");
assert.equal(playerText.querySelector(".subtitle-overlay-line").dataset.subtitleIndex, "1");
state.subtitles[1].text = "（足音）";
repaint();
assert.equal(playerText.textContent, "");
assert.equal(rendered, null);
state.subtitles[1].text = phrase;
annotations.checked = true;
repaint();
assert.deepEqual(rendered, decodeVobSub(cue));
assert.equal(playerText.textContent, "");
minimum.value = "i+1";
video.currentTime = 5;
video.dispatchEvent(new Event("seeked"));
assert.equal(position, null);
assert.equal(badge.textContent, "");
assert.equal(lines().length, 0);
video.currentTime = 3.5;
state.subtitles = [{start: 3.17, end: 4.19, text: "Unrelated translation"}];
annotations.checked = false;
toggle.checked = false;
setVobSub("/library/file/5", true);
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden && !toggle.checked && !row.hidden);
toggle.click();
assert.ok(!canvas.hidden && toggle.checked);
assert.equal(lines().length, 0);
assert.deepEqual(rendered, decodeVobSub(cue));
assert.equal(badge.textContent, "");
assert.equal(playerText.textContent, "");
annotations.checked = true;
const {loadSubtitleTracks} = await import("../dist/esm/subtitles/playback-tracks.js");
await loadSubtitleTracks({vobSubUrl: "/library/file/6"});
await new Promise(resolve => setImmediate(resolve));
assert.ok(!canvas.hidden && !row.hidden);
toggle.checked = false;
let finishText;
const pendingText = new Promise(resolve => { finishText = resolve; });
globalThis.fetch = url => url.endsWith("/failed.srt") ? pendingText : originalFetch(url);
const mixed = loadSubtitleTracks({
    subtitleUrl: "/failed.srt", vobSubUrl: "/library/file/6", preferVobSub: true
});
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden && !row.hidden);
finishText(new Response("", {status: 503}));
await assert.rejects(mixed, /503/);
assert.ok(!canvas.hidden && !row.hidden);
globalThis.fetch = originalFetch;
setVobSub("/library/file/7", true);
setVobSub();
await new Promise(resolve => setImmediate(resolve));
assert.ok(canvas.hidden && !row.hidden);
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
state.subtitles = [{start: 3.17, end: 4.19, text: "前"}, {start: 3.4, end: 3.74, text: "後"}];
video.currentTime = 3.2;
toggle.checked = true;
setVobSub("/library/file/8", true);
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(painted, [[2, 4]]);
selection.selectAllChildren(lines()[0]);
function seek(time) {
    video.currentTime = time;
    video.dispatchEvent(new Event("seeked"));
}
seek(3.5);
assert.deepEqual(painted, [[2, 4], [6, 1]]);
assert.deepEqual([...lines()].map(line => line.textContent), ["前", "後"]);
assert.equal(getCleanSelectedText(), "前");
selection.selectAllChildren(lines()[1]);
assert.equal(getSubtitleIndexFromSelection(), 1);
seek(3.8);
assert.deepEqual(painted, [[2, 4]]);
assert.equal(lines().length, 1);
seek(5);
assert.deepEqual(painted, []);
seek(3.5);
seek(3.5);
assert.deepEqual(painted, [[2, 4], [6, 1]]);
assert.equal(lines().length, 2);
toggle.click();
assert.equal(lines().length, 0);
toggle.click();
assert.equal(lines().length, 2);
setVobSub();
proto.getContext = originalContext;

const {matchBitmapText} = await import("../dist/esm/subtitles/bitmap-playback.js");
const simultaneous = parseVobSub(pairIndex.replace("03:400", "03:170"), pair).cues;
assert.deepEqual(matchBitmapText(simultaneous, [
    {start: 3.17, end: 3.51, text: "短い"},
    {start: 3.17, end: 4.19, text: "長い"}
]), [1, 0]);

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
const rows = layer.show(picture, pixels, {text: "（相沢祐一）"}, 2);
const {colorVobSub} = await import("../dist/esm/subtitles/vobsub-colors.js");
colorVobSub(picture, pixels, rows, "（相沢祐一）", {
    enabled: true,
    findMatchesInText: () => [{start: 1, end: 3, status: "new"}],
    statusSettings: {new: {enabled: true, color: "#77b7d8"}}
});
const pixel = (x, y) => [...pixels.slice((y * picture.width + x) * 4, (y * picture.width + x + 1) * 4)];
assert.deepEqual(pixel(40, 30), [119, 183, 216, 255]);
assert.deepEqual(pixel(40, 10), picture.rgba[1]);
assert.deepEqual(pixel(40, 17), [9, 45, 81, 255]);
assert.deepEqual(pixel(80, 30), picture.rgba[1]);
const name = lines()[0];
assert.equal(name.textContent, "（相沢祐一）");
assert.ok(parseFloat(name.style.top) >= 15, "selection must start below the reading");
const kanji = [...name.childNodes].find(node => node.textContent === "相沢祐一");
selection.setBaseAndExtent(kanji, 1, kanji, 2);
assert.equal(getCleanSelectedText(), "沢");
assert.equal(getSubtitleIndexFromSelection(), 2);

// Measured ink extents from two-line broadcast captions. Compare every pixel,
// including the uncolored neighbors on both sides of each highlighted word.
function checkColors(text, words, bands) {
    layer.clear();
    const frame = {...picture, width: 760, height: 137};
    const ink = new Uint8ClampedArray(frame.width * frame.height * 4);
    const expected = ink.slice();
    for (const [top, left, right, highlighted] of bands) {
        for (let y = top; y < top + 56; y++) {
            for (let x = left; x < right; x++) {
                const offset = (y * frame.width + x) * 4;
                ink.set(frame.rgba[1], offset);
                expected.set(highlighted ? [119, 183, 216, 255] : frame.rgba[1], offset);
            }
        }
    }
    const rows = layer.show(frame, ink, {text}, 3);
    colorVobSub(frame, ink, rows, text, {
        enabled: true,
        findMatchesInText: source => words.map(word => {
            const start = source.indexOf(word);
            assert.ok(start >= 0);
            return {start, end: start + word.length, status: "new"};
        }),
        statusSettings: {new: {enabled: true, color: "#77b7d8"}}
    });
    const mismatch = ink.findIndex((value, i) => value !== expected[i]);
    assert.equal(mismatch, -1, text + " at column " + Math.floor(mismatch / 4) % frame.width);
    assert.deepEqual([...lines()].map(line => line.textContent), text.split("\n"));
}

checkColors("〈赤い雪\n赤く染まった世界〉→", ["赤い", "世界"], [
    [5, 5, 23], [5, 32, 147, true], [5, 155, 208],
    [76, 32, 388], [76, 395, 512, true], [76, 521, 538], [76, 551, 600]
]);
checkColors("（名雪） １００メートルを\n７秒で走れば間に合うよ", ["名雪", "メートル", "走れ"], [
    [5, 5, 19], [5, 26, 142, true], [5, 149, 164], [5, 212, 294],
    [5, 300, 536, true], [5, 543, 592],
    [75, 34, 74], [75, 86, 201], [75, 207, 323, true], [75, 331, 682]
]);
checkColors("（名雪） いいよ それくらい\nいってきまーす！", ["それくらい", "す"], [
    [5, 5, 164], [5, 211, 380], [5, 452, 745, true],
    [77, 30, 382], [77, 390, 444, true], [77, 468, 487]
]);
checkColors("なぁに！ 平気ですよ！\nうん？ どうしたの？", ["平気", "どうしたの"], [
    [5, 5, 176], [5, 203, 222], [5, 305, 422, true], [5, 430, 599], [5, 626, 646],
    [76, 6, 117], [76, 136, 166], [76, 249, 540, true], [76, 560, 589]
]);
// Two vertical columns, right to left, with a narrow reading beside the first.
layer.clear();
const vertical = {...picture, width: 170, height: 660};
const verticalPixels = new Uint8ClampedArray(vertical.width * vertical.height * 4);
const expectedPixels = verticalPixels.slice();
const dialogue = "（栞の母） 寒くない？ 栞\n（栞） うん… 平気";
for (const [left, right, top, bottom, highlight] of [
    [138, 164, 10, 97, false],
    [76, 133, 4, 223, false], [76, 133, 266, 500, true], [76, 133, 512, 558, false],
    [76, 133, 602, 655, false],
    [5, 62, 4, 102, false], [5, 62, 150, 319, false], [5, 62, 360, 474, true]
]) {
    for (let y = top; y < bottom; y++) {
        for (let x = left; x < right; x++) {
            const offset = (y * vertical.width + x) * 4;
            verticalPixels.set(vertical.rgba[1], offset);
            expectedPixels.set(highlight ? [119, 183, 216, 255] : vertical.rgba[1], offset);
        }
    }
}
const columns = layer.show(vertical, verticalPixels, {text: dialogue}, 141);
const [rightColumn, leftColumn] = lines();
assert.equal(getComputedStyle(leftColumn).writingMode, "vertical-rl");
assert.ok(parseFloat(rightColumn.style.left) > parseFloat(leftColumn.style.left));
selection.setBaseAndExtent(leftColumn.lastChild, 0, leftColumn.lastChild, 2);
assert.equal(getCleanSelectedText(), "平気");
assert.equal(getSubtitleIndexFromSelection(), 141);
colorVobSub(vertical, verticalPixels, columns, dialogue, {
    enabled: true,
    findMatchesInText: source => ["寒くない", "平気"].map(word => {
        const start = source.indexOf(word);
        return {start, end: start + word.length, status: "new"};
    }),
    statusSettings: {new: {enabled: true, color: "#77b7d8"}}
});
assert.equal(verticalPixels.findIndex((value, i) => value !== expectedPixels[i]), -1);
controller.abort();
dom.window.close();
