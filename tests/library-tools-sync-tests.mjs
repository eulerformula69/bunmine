import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom("library");
const { bindVocabularySync } = await import("../dist/esm/library/vocabulary-sync.js");
const { lt } = await import("../dist/esm/library/library-i18n.js");
const byId = id => document.getElementById(id);
const wait = () => new Promise(resolve => setImmediate(resolve));

for (const id of ["downloadMissingSubtitlesBtn", "relinkSeriesFilesBtn"]) {
    assert.equal(document.querySelectorAll(`#${id}`).length, 1, "don't duplicate an action between Files and Tools");
    assert.ok(byId("filesTab").contains(byId(id)), "subtitle actions belong beside the files");
    assert.ok(!byId("fileList").contains(byId(id)), "repainting file rows won't erase the controls");
}
assert.ok(byId("seriesDetailCover").parentElement.contains(byId("changeSeriesCoverBtn")));
assert.ok(byId("tool-panel-manage").contains(byId("deleteSeriesBtn")));
assert.match(byId("tool-panel-manage").textContent, /not files on disk/);
assert.ok(!byId("filesTab").contains(byId("deleteSeriesBtn")));

const button = byId("vocabularySync");
const status = byId("vocabularySyncStatus");
byId("tool-nav-preparation").setAttribute("aria-pressed", "true");
byId("preparationStart").value = "";
const syncRequests = [];
let settle;
const events = [];
document.addEventListener("vocabulary-synced", event => events.push(event.detail));
globalThis.fetch = (url, options) => {
    syncRequests.push({url, method: options?.method});
    assert.ok(url.endsWith("/known-anki-words/refresh"), "don't call any tools forecast/queue endpoint from Sync");
    return new Promise(resolve => { settle = resolve; });
};
bindVocabularySync();
button.click();
button.dispatchEvent(new MouseEvent("click"));
assert.equal(syncRequests.length, 1, "a repeat click cannot launch another sync while one is in progress");
assert.equal(syncRequests[0].method, "POST");
assert.equal(button.disabled, true);
assert.equal(status.textContent, lt("vocabularySyncRunning"));
const updatedAt = "2026-12-29T15:30:00Z";
settle(Response.json({updatedAt}));
await wait();
assert.equal(button.disabled, false);
assert.deepEqual(events, [{updatedAt}], "one refresh event only after the central POST succeeds");
assert.notEqual(status.textContent, lt("vocabularySyncRunning"));
button.click();
settle(Response.json({}, {status: 503}));
await wait();
assert.equal(button.disabled, false);
assert.deepEqual(events, [{updatedAt}], "failed sync must not refresh any tools");
assert.equal(status.textContent, lt("vocabularySyncFailed"));

dom.window.close();
console.log("library tools relocation and independent Anki sync tests passed");
