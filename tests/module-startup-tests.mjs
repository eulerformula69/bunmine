import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const page = process.argv[2] || "player";
const dom = installDom(page);
const calls = [];
const settingsPatches = [];
const storedSettings = { "shortcut.keyPlay": "KeyP", language: "en", playerVolume: "0.35", sidebarWidth: "360px", subtitlesVisible: false, deckName: "Existing deck" };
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
    window.innerWidth = 844;
    window.innerHeight = 390;
    window.matchMedia = query => ({ matches: query.includes("pointer: coarse") });
    await import("../dist/esm/bootstrap.js");
    await new Promise(resolve=>setTimeout(resolve,100));
    assert.ok(calls.some(url=>url.endsWith('/videos')), "Player startup must restore the video list");
    const sidebar = document.getElementById("toggleSubs");
    assert.equal(sidebar.getAttribute("aria-expanded"), "false", "Landscape touch playback starts with the whole frame");
    sidebar.click();
    assert.equal(sidebar.getAttribute("aria-expanded"), "true");
    document.getElementById("closeSubtitleSidebarBtn").click();
    const video = document.getElementById("video");
    Object.defineProperty(video, "duration", { value: 100, configurable: true });
    video.currentTime = 3;
    document.getElementById("seekBack").click();
    assert.equal(video.currentTime, 0);
    document.getElementById("seekForward").click();
    assert.equal(video.currentTime, 5);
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
document.getElementById("settingsBtn").click();
document.querySelector('[data-settings-tab="shortcuts"]').click();
const playKey = document.getElementById("shortcut-keyPlay");
assert.equal(playKey.value, "P");
const volumeUp = document.getElementById("shortcut-keyVolumeUp");
const volumeDown = document.getElementById("shortcut-keyVolumeDown");
assert.equal(volumeUp.value, "Wheel ↑");
assert.equal(volumeDown.value, "Wheel ↓");
const wheel = (target, deltaY, modifiers = {}) => target.dispatchEvent(
    new window.WheelEvent("wheel", {deltaY, bubbles: true, cancelable: true, ...modifiers})
);
const press = (target, code, modifiers = {}) => target.dispatchEvent(
    new window.KeyboardEvent("keydown", {code, bubbles: true, cancelable: true, ...modifiers})
);
press(playKey, "KeyS");
assert.equal(playKey.value, "P");
assert.ok(document.getElementById("shortcutStatus").textContent);
press(playKey, "KeyK", {altKey: true});
assert.equal(playKey.value, "Alt+K");
await new Promise(resolve => setImmediate(resolve));
assert.equal(storedSettings["shortcut.keyPlay"], "Alt+KeyK");
assert.equal(press(document, "KeyK", {altKey: true}), true);
// Non-focused volume field must not capture ordinary settings-page scrolling.
assert.equal(wheel(volumeUp, -100, {shiftKey: true}), true);
press(volumeUp, "KeyU");
assert.equal(volumeUp.value, "U");
press(volumeDown, "KeyU");
assert.equal(volumeDown.value, "Wheel ↓");
assert.ok(document.getElementById("shortcutStatus").textContent);
volumeDown.focus();
assert.equal(wheel(volumeDown, 100, {shiftKey: true}), false);
assert.equal(volumeDown.value, "Shift+Wheel ↓");
await new Promise(resolve => setImmediate(resolve));
assert.equal(storedSettings["shortcut.keyVolumeUp"], "KeyU");
assert.equal(storedSettings["shortcut.keyVolumeDown"], "Shift+WheelDown");
document.getElementById("closeSettingsBtn").click();
if (page === "player") {
    assert.equal(press(document, "KeyP"), true);
    assert.equal(press(document, "KeyK", {altKey: true}), false);
    assert.equal(press(document, "KeyK", {ctrlKey: true}), true);
    assert.equal(press(document.getElementById("deckName"), "KeyK", {altKey: true}), true);
    const video = document.getElementById("video");
    const volume = document.getElementById("volume");
    const container = document.getElementById("videoContainer");
    video.volume = 0.5;
    assert.equal(wheel(container, -100), true, "Reassigned wheel must no longer change volume");
    assert.equal(video.volume, 0.5);
    assert.equal(press(document, "KeyU"), false);
    assert.equal(video.volume, 0.55);
    assert.equal(volume.value, "0.55");
    assert.equal(wheel(container, 100), true);
    assert.equal(wheel(container, 100, {shiftKey: true}), false);
    assert.equal(video.volume, 0.5);
}
document.getElementById("settingsBtn").click();
document.getElementById("shortcutReset").click();
await new Promise(resolve => setImmediate(resolve));
assert.equal(storedSettings["shortcut.keyPlay"], "Space");
assert.equal(playKey.value, "Space");
assert.equal(storedSettings["shortcut.saveCandidate"], "Alt+KeyQ");
assert.equal(storedSettings["shortcut.keyVolumeUp"], "WheelUp");
assert.equal(storedSettings["shortcut.keyVolumeDown"], "WheelDown");
assert.equal(volumeUp.value, "Wheel ↑");
assert.equal(volumeDown.value, "Wheel ↓");
if (page === "player") {
    document.getElementById("closeSettingsBtn").click();
    const video = document.getElementById("video");
    const container = document.getElementById("videoContainer");
    assert.equal(wheel(container, -100), false);
    assert.equal(video.volume, 0.55);
    assert.equal(wheel(container, 100), false);
    assert.equal(video.volume, 0.5);
    assert.equal(wheel(container, 0, {deltaX: 100}), true);
    assert.equal(wheel(document.getElementById("fragment"), -100), true);
    assert.equal(video.volume, 0.5);
    const {settingsAutosaveTimerState}=await import("../dist/esm/player/settings.js");
    clearTimeout(settingsAutosaveTimerState.value);
}
dom.window.close();
console.error = originalError;
assert.deepEqual(errors, [], "Page startup must not report errors");
console.log(`${page} module startup passed`);
