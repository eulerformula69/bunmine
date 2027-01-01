import { bindSelectionButtonAction } from "./selection-button.js";
import type { AnkiMediaController } from "./anki-actions.js";
import { fetchNoteIdsByQuery } from "../anki/notes.js";
import { escapeAnkiSearchValue } from "../highlighter/word-index-sync.js";

export async function latestDeckNote(
    snapshot: { ankiUrl: string; deckName: string },
    findNotes = fetchNoteIdsByQuery
): Promise<number> {
    const query = 'deck:"' + escapeAnkiSearchValue(snapshot.deckName) + '"';
    const ids = await findNotes(snapshot.ankiUrl, query);
    return ids.reduce((last, id) => Math.max(last, id), 0);
}

export function updateManualCardButton(): void {
    const button = document.getElementById("updateLastCardBtn");
    const enabled = document.getElementById("manualCardUpdateEnabled") as HTMLInputElement | null;
    if (button) button.hidden = enabled?.checked !== true;
    const selectionButton = document.getElementById("updateSelectionCardBtn");
    if (selectionButton) selectionButton.hidden = enabled?.checked !== true;
}

export function bindManualCardUpdate(
    controller: AnkiMediaController,
    translate: (key: "manualCardDeckEmpty" | "manualCardUpdated" | "manualCardUpdating") => string,
    toast: (message: string, type: string, timeout?: number) => HTMLElement | void,
    findNotes = fetchNoteIdsByQuery
): void {
    const button = document.getElementById("updateLastCardBtn") as HTMLButtonElement | null;
    document.getElementById("manualCardUpdateEnabled")?.addEventListener("change", updateManualCardButton);
    const selectionButton = document.getElementById("updateSelectionCardBtn") as HTMLButtonElement | null;
    let updating = false;
    const update = async () => {
        if (updating || !button || button.hidden || document.querySelector("#fragment:not([hidden])")) return;
        updating = true;
        button.disabled = true;
        if (selectionButton) selectionButton.disabled = true;
        let selecting = true;
        const pending = toast(translate("manualCardUpdating"), "info", 0);
        try {
            const snapshot = controller.buildSnapshot();
            const latest = await latestDeckNote(snapshot, findNotes);
            if (!latest) throw new Error(translate("manualCardDeckEmpty"));
            const work = controller.updateNote(latest, snapshot);
            // The target and scene are fixed. The next click may select a different note.
            selecting = false;
            updating = false;
            button.disabled = false;
            if (selectionButton) selectionButton.disabled = false;
            await work;
            pending?.remove();
            toast(translate("manualCardUpdated"), "success", 5000);
        } catch (error) {
            toast(error instanceof Error ? error.message : String(error), "error");
        } finally {
            pending?.remove();
            if (selecting) {
                updating = false;
                button.disabled = false;
                if (selectionButton) selectionButton.disabled = false;
            }
        }
    };
    button?.addEventListener("click", update);
    bindSelectionButtonAction(selectionButton, update);
}
