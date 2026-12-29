import { apiJson, getApiErrorMessage } from "../core/api.js";
import { libraryCurrentLangState, lt } from "./library-i18n.js";

export function formatVocabularyTimestamp(value?: string | null) {
    const time = value ? new Date(value) : undefined;
    if (!time || !Number.isFinite(time.getTime())) return undefined;
    return new Intl.DateTimeFormat(libraryCurrentLangState.value, {
        dateStyle: "short", timeStyle: "short",
    }).format(time);
}

export function bindVocabularySync() {
    const button = document.querySelector<HTMLButtonElement>("#vocabularySync");
    const status = document.getElementById("vocabularySyncStatus");
    if (!button || !status) return;
    let syncing = false;
    button.addEventListener("click", async () => {
        if (syncing) return;
        syncing = true;
        button.disabled = true;
        button.setAttribute("aria-busy", "true");
        status.textContent = lt("vocabularySyncRunning");
        try {
            const {response, data} = await apiJson<{updatedAt?: string}>("/known-anki-words/refresh", {
                method: "POST", headers: {"Content-Type": "application/json"}, body: "{}",
            });
            const date = formatVocabularyTimestamp(data.updatedAt);
            if (!response.ok || !date) throw new Error(getApiErrorMessage(data, lt("vocabularySyncFailed")));
            status.textContent = lt("vocabularySyncDone", {date});
            document.dispatchEvent(new CustomEvent("vocabulary-synced", {detail: {updatedAt: data.updatedAt}}));
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : lt("vocabularySyncFailed");
        } finally {
            syncing = false;
            button.disabled = false;
            button.removeAttribute("aria-busy");
        }
    });
}
