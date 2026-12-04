import { installDom } from "./dom-environment.mjs";
const dom = installDom();
import assert from "node:assert/strict";

const element = id => document.getElementById(id);
let storedSettings = {};
globalThis.fetch = async (url, options) => {
    assert.equal(url, "/player-settings");
    if (options?.method === "PATCH") Object.assign(storedSettings, JSON.parse(options.body));
    return Response.json({ settings: storedSettings });
};
const machine = await import("../dist/esm/core/machine-settings.js");
async function loadStoredSettings(values) {
    await new Promise(resolve => setImmediate(resolve));
    storedSettings = values;
    await machine.initializeMachineSettings();
    context.loadSettings();
}
const context = await import("../dist/esm/player/settings.js");
const button = element("imageSubtitleMode");
element("wordAudioField").value = "CustomSound";
context.saveSettingsLocal({ silent: true });
element("wordAudioField").value = "";
context.loadSettings();
assert.equal(element("wordAudioField").value, "CustomSound");
context.initSettingsAutosave();
context.initSettingsAutosave();
assert.equal(element("removeCandidateAfterAddEnabled").checked, false);
assert.equal(button.textContent, "All text");
button.click();
assert.equal(button.value, "timed");
assert.equal(button.getAttribute("aria-pressed"), "true");
await new Promise(resolve => setImmediate(resolve));
assert.equal(storedSettings.imageSubtitleMode, "timed");
context.applyLanguage("ru");
assert.equal(button.textContent, "По времени");
button.value = "all";
await loadStoredSettings({ imageSubtitleMode: "timed", includeImageSubtitle: false });
assert.equal(button.value, "timed");
assert.equal(button.disabled, true);
await loadStoredSettings({ removeCandidateAfterAddEnabled: true });
assert.equal(element("removeCandidateAfterAddEnabled").checked, true);
element("removeCandidateAfterAddEnabled").checked = false;
context.saveSettingsLocal({ silent: true });
await new Promise(resolve => setImmediate(resolve));
assert.equal(storedSettings.removeCandidateAfterAddEnabled, false);
element("includeImageSubtitle").checked = true;
element("includeImageSubtitle").dispatchEvent(new Event("change"));
assert.equal(button.disabled, false);
await loadStoredSettings({});
assert.equal(button.value, "all");
assert.equal(button.textContent, "Весь текст");
button.click();
button.click();
assert.equal(button.value, "all");
console.log("Image subtitle mode toggle, persistence, migration, and translation tests passed");

clearTimeout(context.settingsAutosaveTimerState.value);
dom.window.close();
