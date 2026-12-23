import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { bindAnkiFieldSuggestions } from "../dist/esm/anki/field-suggestions.js";

const dom = new JSDOM(readFileSync("frontend/settings-modal.html", "utf8"));
globalThis.document = dom.window.document;
globalThis.Option = dom.window.Option;
const model = document.querySelector("#ankiNoteType");
const sentence = document.querySelector("#sentenceField");
const tick = () => new Promise(resolve => setImmediate(resolve));
let release;
globalThis.fetch = async (_, { body }) => {
    const { action, params } = JSON.parse(body);
    if (action === "modelNames") return Response.json({ result: ["Old", "New"] });
    assert.equal(action, "modelFieldNames");
    if (params.modelName === "Old") await new Promise(resolve => { release = resolve; });
    return Response.json({ result: [params.modelName + "Field"] });
};
bindAnkiFieldSuggestions();
document.querySelector('[data-settings-tab="anki"]').click();
await tick();
assert.equal(model.list.options.length, 2);
for (const name of ["Old", "New"]) {
    model.value = name;
    model.dispatchEvent(new dom.window.Event("input"));
}
await tick();
release();
await tick();
assert.equal(sentence.list.options[0].value, "NewField");
assert.equal(sentence.value, "Sentence");
globalThis.fetch = async () => { throw Error("offline"); };
document.querySelector('[data-settings-tab="anki"]').click();
await tick();
assert.equal(sentence.list.options.length, 0);
assert.equal(document.querySelector("#ankiFieldsUnavailable").hidden, false);
assert.equal(sentence.value, "Sentence");
dom.window.close();
