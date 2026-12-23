import assert from "node:assert/strict";

const context = await import("../dist/esm/player/known-basic-actions.js");

const events = [];
const actions = context.createKnownBasicActions({
    tokenize: async () => [{ surface: "食べた", role: "lexical", pos: ["動詞"], lemma: "食べる" }],
    request: async (_path, options) => {
        events.push(JSON.parse(options.body).word);
        return { response: { ok: true }, data: { added: true } };
    },
    translate: (key) => key,
    toast: (message) => events.push(message),
    markMature: (word) => events.push(`mature:${word}`),
    hideButton: () => events.push("hidden"),
    clearSelection: () => events.push("cleared"),
});

assert.equal(await actions.dictionaryForm("食べた"), "食べる");
await actions.addWord("食べた");
assert.deepEqual(events.slice(0, 4), ["食べる", "mature:食べる", "cleared", "hidden"]);

const failureEvents = [];
const unavailable = context.createKnownBasicActions({
    tokenize: async () => { throw new Error("Sudachi unavailable"); },
    request: async () => { throw new Error("Unexpected write"); },
    translate: (key) => key,
    toast: (message) => failureEvents.push(message),
    markMature: () => failureEvents.push("mature"),
    hideButton: () => failureEvents.push("hidden"),
    clearSelection: () => failureEvents.push("cleared"),
});
await assert.rejects(unavailable.dictionaryForm("食べた"), /Sudachi unavailable/);
await unavailable.addWord("食べた");
assert.deepEqual(failureEvents, ["toastKnownBasicAddFailed"]);

console.log("Known-basic actions tests passed");

const { JSDOM } = await import("jsdom");
const dom = new JSDOM("<body></body>");
globalThis.document = dom.window.document;
globalThis.window = dom.window;
const requests = [];
let refreshed = false;
const undoable = context.createKnownBasicActions({
    tokenize: async () => [{ surface: "猫", role: "lexical" }],
    request: async (path, options) => {
        requests.push([path, JSON.parse(options.body)]);
        return { response: { ok: true }, data: { added: true, undoToken: "one" } };
    },
    translate: key => key, toast: () => {}, markMature: () => {},
    clearSelection: () => {}, hideButton: () => {},
    onUndo: async () => { refreshed = true; },
});
await undoable.addWord("猫");
document.querySelector("button").click();
await new Promise(resolve => setImmediate(resolve));
assert.deepEqual(requests[1], ["/known-basic-words/undo", { word: "猫", undoToken: "one" }]);
assert.ok(refreshed);
dom.window.close();
