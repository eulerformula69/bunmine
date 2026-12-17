import { apiJson } from "./api.js";

export function getHighlightWordFieldNames() {
    const raw = (document.getElementById("highlightWordField") as HTMLInputElement | null)?.value || "Word";

    return raw
        .split(",")
        .map((field) => field.trim())
        .filter(Boolean);
}

export function getHighlightDeckNames() {
    const raw = (document.getElementById("highlightDeckNames") as HTMLInputElement | null)?.value
        || (document.getElementById("deckName") as HTMLInputElement | null)?.value
        || "";

    return raw
        .split(",")
        .map((deck) => deck.trim())
        .filter(Boolean);
}

export async function requestHighlightRefresh({ fullRebuild = false } = {}) {
    const ankiUrl = (document.getElementById("ankiUrl") as HTMLInputElement | null)?.value?.trim();
    const autoRefresh = (document.getElementById("ankiHighlightAutoRefreshInterval") as HTMLSelectElement | null)?.value || "daily";
    const wordFields = getHighlightWordFieldNames();
    const deckNames = getHighlightDeckNames();

    if (!ankiUrl || !deckNames.length || !wordFields.length) {
        throw new Error("Set AnkiConnect URL, highlight decks and word fields first.");
    }

    const { response, data } = await apiJson("/known-anki-words/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            ankiUrl,
            decks: deckNames,
            wordFields,
            autoRefresh,
            fullRebuild
        })
    });

    if (!response.ok || data.error) {
        throw new Error(String(data.error || "Failed to refresh known-anki-words.json"));
    }

    return data;
}
