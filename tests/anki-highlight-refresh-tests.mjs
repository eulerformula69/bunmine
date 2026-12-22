import assert from "node:assert/strict";
import { mock } from "node:test";
import { installDom } from "./dom-environment.mjs";

const dom = installDom();
document.getElementById("ankiUrl").value = "http://localhost:8765";
document.getElementById("highlightDeckNames").value = "Japanese";

const { refreshKnownAnkiWordsFromAnki } = await import("../dist/esm/highlighter/word-index-sync.js");
const { ankiRuntimeWordStatusMap } = await import("../dist/esm/highlighter/word-status-store.js");
const requests = [];

globalThis.fetch = async (url, options) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path === "/known-anki-words/refresh") {
        assert.deepEqual(JSON.parse(options.body).decks, ["Japanese"]);
        options.signal?.throwIfAborted();
        await new Promise((resolve) => setTimeout(resolve, 121000));
        options.signal?.throwIfAborted();
        return Response.json({ count: 1 });
    }
    if (path === "/known-anki-words") {
        assert.equal(new URL(url).searchParams.get("view"), "player");
        return Response.json({ data: { words: { "ねこ": { status: "mature" } } } });
    }
    assert.equal(path, "/known-basic-words");
    return Response.json({ words: [] });
};

mock.timers.enable({ apis: ["setTimeout"] });
try {
    const result = refreshKnownAnkiWordsFromAnki();
    mock.timers.tick(121000);
    assert.equal((await result).count, 1);
    assert.equal(ankiRuntimeWordStatusMap.get("ねこ")?.status, "mature");
    assert.deepEqual(requests, ["/known-anki-words/refresh", "/known-anki-words", "/known-basic-words"]);
} finally {
    mock.timers.reset();
    dom.window.close();
}
console.log("Anki highlight refresh waits for long updates and reloads the word cache");
