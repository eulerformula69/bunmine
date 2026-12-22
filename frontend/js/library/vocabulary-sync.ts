import { apiJson, getApiErrorMessage } from "../core/api.js";
import { lt } from "./library-i18n.js";

type Actions = {
    refreshPreparation: () => Promise<void>;
    reloadPreparation: (visible: boolean) => Promise<void>;
};

function selectedTool() {
    return document.querySelector<HTMLElement>('.tools-navigation [aria-pressed="true"]')?.dataset.tool;
}

export function bindVocabularySync(actions: Actions) {
    const button = document.getElementById("vocabularySync") as HTMLButtonElement;
    const status = document.getElementById("vocabularySyncStatus")!;
    let syncing = false;
    let busy = false;

    function setBusy(value: boolean) {
        busy = value;
        button.disabled = syncing || busy;
        if (!button.disabled && status.textContent === "…") status.textContent = "";
    }

    function start() {
        status.textContent = "…";
    }

    function complete(updatedAt?: string | null) {
        status.textContent = updatedAt ? new Date(updatedAt).toLocaleTimeString() : "✓";
        document.dispatchEvent(new Event("vocabulary-synced"));
        const tool = selectedTool();
        if (tool === "coverage" || tool === "recommendations") {
            document.dispatchEvent(new Event(tool + "-tools-opened"));
        }
    }

    button.addEventListener("click", async () => {
        if (selectedTool() === "preparation") {
            await actions.refreshPreparation();
            return;
        }
        syncing = true;
        setBusy(busy);
        start();
        try {
            const {response, data} = await apiJson<{updatedAt?: string}>("/known-anki-words/refresh", {
                method: "POST", headers: {"Content-Type": "application/json"}, body: "{}",
            });
            if (!response.ok || !data.updatedAt) throw new Error(getApiErrorMessage(data, lt("reportFailed")));
            complete(data.updatedAt);
            await actions.reloadPreparation(selectedTool() === "preparation");
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : lt("reportFailed");
        } finally {
            syncing = false;
            setBusy(busy);
        }
    });

    return {start, complete, setBusy, fail(message: string) { status.textContent = message; }};
}
