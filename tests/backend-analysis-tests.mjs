import assert from "node:assert/strict";
globalThis.window = { location: { origin: "http://localhost" } };
const { getJapaneseAnalysisState: state, getJapaneseAnalysisSync: read,
    prefetchJapaneseAnalysis: load } = await import("../dist/esm/japanese/backend-analysis.js");
import { findSubtitleTextMatchesInCues as search } from "../dist/esm/subtitles/search.js";
const { tokenizeJapaneseTextSync } = await import("../dist/esm/japanese/japanese-tokenizer.js");

const item = text => ({ text, tokens: [{ surface: text, start: 0, end: text.length, role: "lexical" }] });
const reply = (items, analysisVersion = "1") => Response.json({
    items, analysisVersion, dictionaryVersion: "core", tokenizerVersion: "test"
});
const requests = [];
globalThis.fetch = (_, { body }) => new Promise(resolve => requests.push({ ...JSON.parse(body), resolve }));
const first = load(["猫", "犬"]);
const second = load(["犬", "鳥"]);
assert.deepEqual(requests.map(r => r.texts), [["猫", "犬"], ["鳥"]]);
assert.equal(state("犬"), "pending");
requests[1].resolve(reply([item("鳥")]));
requests[0].resolve(reply([item("猫"), item("犬")]));
await Promise.all([first, second]);
assert.equal(state("犬"), "complete");

const slow = load(["魚"]);
const fast = load(["雨"]);
requests[3].resolve(reply([item("雨")], "2"));
await fast;
requests[2].resolve(reply([item("魚")]));
await assert.rejects(slow, /Stale/);
assert.equal(read("犬"), undefined);
assert.equal(state("雨"), "complete");

const bad = item("😀叱る");
bad.tokens[0].end--;
globalThis.fetch = async () => reply([item("雪"), bad], "2");
await assert.rejects(load(["雪", bad.text]), /Invalid/);
assert.equal(state("雪"), "error");
assert.equal(read("雪"), undefined);
globalThis.fetch = async () => reply([{ text: "雪", tokens: [] }], "2");
await load(["雪"]);
assert.equal(state("雪"), "incomplete");
globalThis.fetch = async () => reply([item("雪")], "2");
await load(["雪"]);
assert.equal(state("雪"), "complete");

const text = "食べた";
const find = query => search([{ text }], query, tokenizeJapaneseTextSync);
assert.equal(find("食べ").length, 1);
const verb = item(text);
Object.assign(verb.tokens[0], { lemma: "食べる", reading: "タベタ" });
globalThis.fetch = async () => reply([verb], "2");
await load([text]);
for (const query of ["食べる", "たべた", "tabeta"]) assert.equal(find(query).length, 1, query);
console.log("Sudachi cache, recovery and search tests passed");

const order = [];
let release;
globalThis.fetch = async (_, { body }) => {
    const { texts } = JSON.parse(body);
    order.push(...texts);
    if (texts.includes("先")) await new Promise(resolve => { release = resolve; });
    return reply(texts.map(item), "2");
};
const background = load(["後"], () => true, "background");
const visible = load(["先"]);
await new Promise(resolve => setTimeout(resolve, 10));
assert.deepEqual(order, ["先"]);
release();
await Promise.all([visible, background]);
assert.deepEqual(order, ["先", "後"]);

const many = Array.from({ length: 6001 }, (_, index) => "字" + index);
await load(many);
assert.equal(state(many[0]), undefined);
assert.equal(state(many.at(-1)), "complete");
await load([many[0]]);
assert.equal(state(many[0]), "complete");

const { setAnalysisTrack } = await import("../dist/esm/japanese/backend-analysis.js");
setAnalysisTrack([text, ...many]);
globalThis.fetch = async (_, { body }) => reply(JSON.parse(body).texts.map(t => t === text ? verb : item(t)), "2");
await load([text, ...many]);
assert.equal(find("tabeta").length, 1);
await load(Array.from({ length: 6001 }, (_, index) => "外" + index));
assert.equal(find("tabeta").length, 1);
setAnalysisTrack(["別"]);
assert.equal(read(text), undefined);
