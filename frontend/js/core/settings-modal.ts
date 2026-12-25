import { bindShortcutSettings } from "./shortcut-settings.js";
import { bindPlanTransfer } from "./plan-transfer.js";
import { bindAnkiFieldSuggestions } from "../anki/field-suggestions.js";

export function bindSettingsModal(): void {
    bindAnkiFieldSuggestions();
    bindPlanTransfer();
    bindShortcutSettings();
    const modal = document.getElementById("settingsModal")!;
    const trigger = document.getElementById("settingsBtn")!;
    const closeButton = document.getElementById("closeSettingsBtn")!;
    const close = () => {
        if (modal.classList.contains("hidden")) return;
        modal.classList.add("hidden");
        trigger.focus();
    };
    trigger.addEventListener("click", (event) => {
        event.stopPropagation();
        modal.classList.remove("hidden");
        closeButton.focus();
    });
    closeButton.addEventListener("click", close);
    modal.addEventListener("click", (event) => {
        if (event.target === modal) close();
    });
    document.addEventListener("keydown", (event) => {
        if (event.key === "Escape") close();
    });
    modal.querySelectorAll<HTMLElement>(".settings-tab").forEach((tab) => {
        tab.addEventListener("click", () => {
            modal.querySelectorAll(".settings-tab").forEach((item) => {
                item.classList.toggle("active", item === tab);
            });
            modal.querySelectorAll<HTMLElement>(".settings-page").forEach((page) => {
                page.classList.toggle("active", page.dataset.settingsPage === tab.dataset.settingsTab);
            });
        });
    });
}
