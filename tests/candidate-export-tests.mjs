import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom();

const ctx = Object.assign({}, ...await Promise.all(["anki-actions", "candidate-export", "candidate-model"].map(name => import('../dist/esm/player/' + name + '.js'))));
const {t} = await import("../dist/esm/core/translate.js");
const requests = [];
globalThis.fetch = async (url, options) => {
    requests.push([url, JSON.parse(options.body)]);
    return new Response(JSON.stringify({ filename: "media", result: null }));
};
Object.assign(ctx, await import("../dist/esm/anki/media-snapshot.js"));
const stored = new Map([1, 2].map((id) => [id, {
    id, revision: 1, snapshot: {
        videoPayload: { videoFileId: id }, currentIdx: 142,
        audioStart: id * 10, audioEnd: id * 10 + 7,
        combinedText: `before word${id} after`, selectedWord: `word${id}`,
        imageSubtitleText: `before word${id} after`, targetTime: id * 10 + 2,
        imageSubtitleCues: [{ start: id * 10, end: id * 10 + 7, text: `word${id}` }],
        ankiUrl: "anki", deckName: "deck", pictureField: "Picture", audioField: "Audio",
        sentenceField: "Sentence", screenshotMode: "webp", trackIndex: "default", volumeLevel: 1,
    },
}]));
document.getElementById("imageSubtitleMode").value = "all";
document.getElementById("includeImageSubtitle").checked = true;
const exports = ctx.createCandidateExportService({
    source: async (id) => structuredClone(stored.get(id)),
    configure() {},
});
ctx.fetchNotesInfo = async () => [{ fields: {
    Picture: { value: "" }, Audio: { value: "" }, Sentence: { value: "" }
} }];
const media = ctx.createAnkiMediaController({
    translate: String,
    fetchNotesInfo: ctx.fetchNotesInfo,
    validateExportSnapshot: exports.validate,
    getVideoPayload: () => ({ videoFileId: 99 }), getVideoCurrentTime: () => 999,
    getValidatedVolume: () => 1, getActiveSubtitleIndex: () => 0,
    getSubtitleStart: () => 999,
    getSubtitleContext: () => ({ startTime: 999, endTime: 1000, text: "center only" }),
    getGlobalSubtitleDelay: () => 0,
    resetRuntimeHighlightPrefetch() {}, refreshKnownWord: async () => {},
    getHighlightWordFields: () => [], ensureSubtitleStatuses: async () => {},
    prefetchSubtitleStatuses() {},
});
ctx.ankiMediaController = media;

// Candidate export ignores the current video and exports all saved candidate cues.
await media.updateNote(123, (await exports.load(1)).snapshot);
assert.equal(requests[0][1].start, 10);
assert.equal(requests[0][1].end, 17);
assert.equal(requests[0][1].text, "before word1 after");
assert.equal(requests[1][1].end, 17);
assert.equal(requests[2][1].params.note.fields.Sentence, "before word1 after");

// A mode change must apply to an existing candidate, including one saved without image text.
const original = stored.get(1).snapshot;
original.imageSubtitleMode = "all";
original.imageSubtitleText = "";
original.imageSubtitleCues = [];
original.imageSubtitleDelay = 1;
original.context = { start: 0, end: 2, anchor: 1, cues: [
    { start: 9, end: 11, text: "before" },
    { start: 12, end: 14, text: "word1" },
    { start: 14, end: 16, text: "after" },
] };
document.getElementById("imageSubtitleMode").value = "timed";
requests.length = 0;
await media.updateNote(123, (await exports.load(1)).snapshot);
assert.equal(requests[0][1].imageSubtitleMode, "timed");
assert.deepEqual(requests[0][1].imageSubtitleCues, [
    { start: 10, end: 12, text: "before" },
    { start: 13, end: 15, text: "word1" },
    { start: 15, end: 17, text: "after" },
]);
assert.equal(requests[2][1].params.note.fields.Sentence, "before word1 after");
assert.equal(original.imageSubtitleMode, "all");
assert.equal(original.imageSubtitleCues.length, 0);
document.getElementById("includeImageSubtitle").checked = false;
const disabled = ctx.buildImageSubtitleExport((await exports.load(1)).snapshot);
assert.equal(disabled.text, "");
assert.equal(disabled.imageSubtitleCues.length, 0);
document.getElementById("includeImageSubtitle").checked = true;
document.getElementById("imageSubtitleMode").value = "all";
assert.equal(ctx.buildImageSubtitleExport((await exports.load(1)).snapshot).imageSubtitleMode, "all");
document.getElementById("imageSubtitleMode").value = "timed";
const old = { combinedText: "legacy", imageSubtitleText: "legacy" };
assert.throws(() => ctx.buildImageSubtitleExport(old), { message: t("candidateSubtitleTimingMissing") });
document.getElementById("imageSubtitleMode").value = "all";
assert.doesNotThrow(() => ctx.buildImageSubtitleExport(old));
document.getElementById("imageSubtitleMode").value = "timed";

document.getElementById("subtitleAnnotationsVisible").checked = false;
const filtered = ctx.buildImageSubtitleExport({
    combinedText: "（speaker） line 【noise】",
    imageSubtitleCues: [
        { start: 1, end: 2, text: "（speaker） line" },
        { start: 2, end: 3, text: "【noise】" }
    ]
});
assert.equal(filtered.text, "line");
assert.deepEqual(filtered.imageSubtitleCues, [{ start: 1, end: 2, text: "line" }]);
assert.deepEqual(ctx.buildImageSubtitleExport({
    combinedText: "【noise】",
    imageSubtitleCues: [{ start: 1, end: 2, text: "【noise】" }]
}).imageSubtitleCues, []);
document.getElementById("subtitleAnnotationsVisible").checked = true;

// Explicit IDs support export without an active panel (including a future batch caller).
const snapshots = await Promise.all([1, 2].map(async (id) => (await exports.load(id)).snapshot));
assert.deepEqual(snapshots.map((s) => s.audioEnd), [17, 27]);
snapshots[0].context.cues[0].text = "mutation";
assert.equal(stored.get(1).snapshot.context.cues[0].text, "before");

// Export waits for persistence of this ID; it does not block another candidate.
let finish;
exports.trackSave(1, new Promise((resolve) => { finish = resolve; }));
let loaded = false;
const pending = exports.load(1).then((value) => { loaded = true; return value; });
await exports.load(2);
assert.equal(loaded, false);
stored.get(1).revision++;
stored.get(1).snapshot.audioEnd = 19;
finish();
assert.equal((await pending).snapshot.audioEnd, 19);

// Stale snapshots and failed saves cannot silently export old boundaries.
requests.length = 0;
await assert.rejects(media.updateNote(123, snapshots[0]), { message: t("candidateContextChanged") });
assert.equal(requests.length, 0);
exports.trackSave(2, Promise.reject(new Error("save failed")));
await assert.rejects(exports.load(2), /save failed/);
exports.trackSave(2, Promise.resolve());
assert.equal((await exports.load(2)).snapshot.audioEnd, 27);
console.log("Candidate export: manual, independent IDs, save wait, failure and revision checks passed");

// Enqueue two scenes, repeat the first request, then fail its audio.
const calls = [];
let failAudio;
globalThis.fetch = async (url, options) => {
    const payload = JSON.parse(options.body);
    calls.push(payload);
    if (url.endsWith("/audio-to-anki") && payload.start === 10 && !failAudio) {
        return new Promise((_resolve, reject) => { failAudio = reject; });
    }
    return Response.json({filename: "clip", result: null});
};
const a = (await exports.load(1)).snapshot;
const b = (await exports.load(2)).snapshot;
const first = media.updateNote(111, a);
const duplicate = media.updateNote(111, a);
const second = media.updateNote(222, b);
b.combinedText = "changed while waiting";
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls.length, 2);
failAudio(new Error("offline"));
await Promise.all([assert.rejects(first, /offline/), assert.rejects(duplicate, /offline/)]);
await second;
assert.equal(calls.length, 5);
assert.equal(calls.at(-1).params.note.id, 222);
assert.equal(calls.at(-1).params.note.fields.Sentence, "before word2 after");
await media.updateNote(111, a);
assert.equal(calls.at(-1).params.note.id, 111);
await assert.rejects(media.updateNote(111, a, async () => { throw new Error("expired"); }), /expired/);
assert.equal(calls.filter(item => item.action === "updateNoteFields").length, 2);
dom.window.close();
