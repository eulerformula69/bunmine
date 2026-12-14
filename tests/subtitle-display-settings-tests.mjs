import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";

const dom = installDom();
const element = id => document.getElementById(id);
let storedSettings = {};
globalThis.fetch = async (url, options) => {
    assert.equal(url, "/player-settings");
    if (options?.method === "PATCH") Object.assign(storedSettings, JSON.parse(options.body));
    return Response.json({ settings: storedSettings });
};
const machine = await import("../dist/esm/core/machine-settings.js");
const settings = await import("../dist/esm/player/settings.js");
const comprehension = await import("../dist/esm/subtitles/comprehension-level.js");

window.removeEventListener("load", settings.loadSettings);
await machine.initializeMachineSettings();
settings.loadSettings();
settings.initSettingsAutosave();

assert.equal(element("subtitlesVisible").checked, true);
assert.equal(element("subtitleAnnotationsVisible").checked, true);
assert.equal(element("subtitleComprehensionMinimum").value, "i+1");
assert.equal(element("subtitleComprehensionCountKana").checked, false);
assert.equal(document.querySelector('[data-subtitle-visible="true"]').getAttribute("aria-pressed"), "true");
assert.equal(document.querySelector('[data-comprehension-minimum="i+1"]').getAttribute("aria-pressed"), "true");
assert.equal(comprehension.shouldShowSubtitleForComprehensionLevel("i+0"), false);
assert.equal(comprehension.shouldShowSubtitleForComprehensionLevel("i+1"), true);

document.querySelector('[data-subtitle-visible="false"]').click();
assert.equal(element("subtitlesVisible").checked, false);
assert.equal(document.body.classList.contains("subtitles-hidden"), true);

document.querySelector('[data-comprehension-minimum="i+3"]').click();
assert.equal(element("subtitleComprehensionMinimum").value, "i+3");
assert.equal(comprehension.shouldShowSubtitleForComprehensionLevel("i+2"), false);
assert.equal(comprehension.shouldShowSubtitleForComprehensionLevel("i+3"), true);

assert.equal(element("originalSubtitleStyle").checked, false);
element("originalSubtitleStyle").click();
element("subtitleAnnotationsVisible").checked = false;
element("subtitleAnnotationsVisible").dispatchEvent(new Event("change"));
element("subtitleComprehensionCountKana").click();

await new Promise(resolve => setTimeout(resolve, 300));
const saved = storedSettings;
assert.equal(saved.subtitlesVisible, false);
assert.equal(saved.originalSubtitleStyle, true);
assert.equal(saved.subtitleAnnotationsVisible, false);
assert.equal(saved.subtitleComprehensionMinimum, "i+3");
assert.equal(saved.subtitleComprehensionCountKana, true);
element("originalSubtitleStyle").checked = false;
settings.loadSettings();
assert.equal(element("originalSubtitleStyle").checked, true);
assert.equal(element("subtitleComprehensionCountKana").checked, true);
assert.equal("showComprehensionI0" in saved, false);

storedSettings = {
    showComprehensionI0: false,
    showComprehensionI1: false,
    showComprehensionI2: true,
    showComprehensionI3: true,
    showComprehensionI4: true,
    showComprehensionI5Plus: true
};
await machine.initializeMachineSettings();
settings.loadSettings();
assert.equal(element("subtitlesVisible").checked, true);
assert.equal(element("subtitleAnnotationsVisible").checked, true);
assert.equal(element("subtitleComprehensionMinimum").value, "i+2");
assert.equal(element("subtitleComprehensionCountKana").checked, false);

storedSettings = {
    showComprehensionI0: false,
    showComprehensionI1: false,
    showComprehensionI2: false,
    showComprehensionI3: false,
    showComprehensionI4: false,
    showComprehensionI5Plus: false
};
await machine.initializeMachineSettings();
settings.loadSettings();
assert.equal(element("subtitlesVisible").checked, false);
assert.equal(document.body.classList.contains("subtitles-hidden"), true);

console.log("Subtitle visibility, threshold, persistence, and migration tests passed");

clearTimeout(settings.settingsAutosaveTimerState.value);
dom.window.close();
