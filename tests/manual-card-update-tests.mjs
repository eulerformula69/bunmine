import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom();
const { bindManualCardUpdate, updateManualCardButton } = await import("../dist/esm/player/manual-card-update.js");
globalThis.fetch = async (url) => {
    assert.equal(url, "/player-settings");
    return Response.json({ settings: {} });
};
const machine = await import("../dist/esm/core/machine-settings.js");
const settings = await import("../dist/esm/player/settings.js");
const { showToast } = await import("../dist/esm/core/notifications.js");
const button = document.getElementById("updateLastCardBtn");
const selectionButton = document.getElementById("updateSelectionCardBtn");
const enabled = document.getElementById("manualCardUpdateEnabled");
const updates = [], messages = [], queries = [];
let ids = [12, 89, 33];
bindManualCardUpdate({
    buildSnapshot: () => ({ ankiUrl: "anki", deckName: 'My "Deck"' }),
    updateNote: async (id, snapshot) => updates.push([id, snapshot])
}, key => key, (message, type, timeout) => {
    messages.push([message, type, timeout]);
    return showToast(message, type, 0);
}, async (...args) => {
    queries.push(args);
    return ids;
});
const settle = () => new Promise(resolve => setTimeout(resolve, 0));
selectionButton.click();
assert.equal(document.querySelector(".mp-toast-info").textContent, "manualCardUpdating");
assert.equal(selectionButton.disabled, true);
button.click();
await settle();
assert.equal(updates.length, 1);
assert.equal(updates[0][0], 89);
assert.equal(queries[0][1], 'deck:"My \\"Deck\\""');
assert.equal(button.disabled, false);
assert.equal(selectionButton.disabled, false);
assert.equal(document.querySelector(".mp-toast-info"), null);
assert.equal(document.querySelector(".mp-toast-success").textContent, "manualCardUpdated");
assert.deepEqual(messages.at(-1), ["manualCardUpdated", "success", 5000]);
ids = [];
button.click();
await settle();
assert.equal(updates.length, 1);
assert.deepEqual(messages.at(-1), ["manualCardDeckEmpty", "error", undefined]);
assert.equal(document.querySelector(".mp-toast-info"), null);
enabled.checked = false;
enabled.dispatchEvent(new Event("change"));
assert.equal(button.hidden, true);
assert.equal(selectionButton.hidden, true);
settings.saveSettingsLocal({ silent: true });
enabled.checked = true;
settings.loadSettings();
assert.equal(enabled.checked, false);
assert.equal(button.hidden, true);
await machine.initializeMachineSettings();
settings.loadSettings();
assert.equal(enabled.checked, true);
updateManualCardButton();
assert.equal(button.hidden, false);
clearTimeout(settings.settingsAutosaveTimerState.value);
dom.window.close();
console.log("Manual card update: latest note, duplicate clicks, empty deck, visibility, and persistence passed");
