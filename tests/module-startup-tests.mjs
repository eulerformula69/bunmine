import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const page = process.argv[2] || "player";
const dom = installDom(page);
const calls = [];
const settingsPatches = [];
const storedSettings = { language: "en", playerVolume: "0.35", sidebarWidth: "360px", subtitlesVisible: false, deckName: "Existing deck" };
const errors = [];
const originalError = console.error;
console.error = (...args) => errors.push(args);
globalThis.fetch = async (url, options) => {
    calls.push(String(url));
    if (String(url).endsWith("/player-settings")) {
        if (options?.method === "PATCH") {
            const patch = JSON.parse(options.body);
            settingsPatches.push(patch);
            Object.assign(storedSettings, patch);
        }
        return Response.json({ settings: storedSettings });
    }
    const action = options?.body ? JSON.parse(options.body).action : undefined;
    return new Response(JSON.stringify(action ? {result: [], error:null} : {series:[],videos:[],candidates:[],words:[]}));
};
if (page === "player") {
    const tokenizer = await import("../dist/esm/japanese/japanese-tokenizer.js");
    tokenizer.japaneseTokenizerPromiseState.value = Promise.resolve({tokenize:()=>[]});
    await import("../dist/esm/bootstrap.js");
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.ok(calls.some(url=>url.endsWith('/videos')), "Player startup must restore the video list");
    const settings = await import("../dist/esm/player/settings.js");
    const modal = document.getElementById("settingsModal");
    document.getElementById("settingsBtn").click();
    assert.equal(modal.classList.contains("hidden"), false);
    assert.equal(document.getElementById("deckName").value, "Existing deck");
    document.getElementById("closeSettingsBtn").click();
    assert.equal(modal.classList.contains("hidden"), true);
    clearTimeout(settings.settingsAutosaveTimerState.value);
} else {
    await import("../dist/esm/library-bootstrap.js");
    await new Promise(resolve=>setTimeout(resolve,50));
    assert.ok(calls.some(url=>url.endsWith('/library/series')));
    const modal = document.getElementById("settingsModal");
    const url = window.location.href;
    document.getElementById("settingsBtn").click();
    assert.equal(modal.classList.contains("hidden"), false);
    assert.equal(window.location.href, url);
    document.querySelector('[data-settings-tab="anki"]').click();
    assert.equal(document.querySelector('[data-settings-page="anki"]').classList.contains("active"), true);
    assert.equal(document.getElementById("deckName").value, "Existing deck");
    assert.equal(document.getElementById("previewAudioBtn").hidden, true);
    assert.equal(document.getElementById("deleteVideoBtn").hidden, true);
    document.getElementById("deckName").value = "Library deck";
    document.getElementById("saveSettingsBtn").click();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(storedSettings.deckName, "Library deck");
    assert.equal(storedSettings.playerVolume, "0.35");
    assert.equal(storedSettings.sidebarWidth, "360px");
    assert.equal(storedSettings.subtitlesVisible, false);
    assert.ok(settingsPatches.every(patch => !("playerVolume" in patch || "sidebarWidth" in patch || "subtitlesVisible" in patch)));
    document.getElementById("closeSettingsBtn").click();
    assert.equal(modal.classList.contains("hidden"), true);
    document.getElementById("settingsBtn").click();
    assert.equal(document.getElementById("deckName").value, "Library deck");
    document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape" }));
    assert.equal(modal.classList.contains("hidden"), true);
}
dom.window.close();
console.error = originalError;
assert.deepEqual(errors, [], "Page startup must not report errors");
console.log(`${page} module startup passed`);
