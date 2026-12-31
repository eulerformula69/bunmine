import { assignShortcut, combination, commands, displayShortcut, isVolumeCommand, resetShortcuts, shortcuts, wheelCombination } from "./shortcuts.js";
import { t } from "./translate.js";

export function refreshShortcutLabels() {
    const assigned = shortcuts();
    for (const command of commands) {
        const field = document.getElementById("shortcut-" + command) as HTMLInputElement | null;
        if (field) field.value = displayShortcut(assigned[command]);
    }
    const ask = document.getElementById("ask");
    if (ask) ask.title = t("keyAsk") + " (" + displayShortcut(assigned.keyAsk) + ")";
    const capture = document.getElementById("addCardToDeck");
    if (capture) capture.title = displayShortcut(assigned.saveCandidate);
    const empty = document.querySelector('#candidatePanel [data-empty="true"]');
    if (empty) empty.textContent = t("candidateEmpty", {shortcut: displayShortcut(assigned.saveCandidate)});
}

export function bindShortcutSettings() {
    const list = document.getElementById("shortcutList");
    const status = document.getElementById("shortcutStatus");
    if (!list || !status) return;
    for (const command of commands) {
        const label = document.createElement("label");
        const text = document.createElement("span");
        text.dataset.i18n = command;
        text.textContent = t(command);
        const input = document.createElement("input");
        input.id = "shortcut-" + command;
        input.readOnly = true;
        input.setAttribute("aria-describedby", "shortcutHelp shortcutStatus");
        const assign = (code: string) => {
            const issue = assignShortcut(command, code);
            status.textContent = issue === "invalid" ? t("shortcutUnsupported")
                : issue ? t("shortcutConflict", {command: t(issue)}) : "";
            refreshShortcutLabels();
        };
        input.addEventListener("keydown", event => {
            if (event.key === "Escape" || event.key === "Tab") return;
            event.preventDefault();
            if (event.repeat || event.isComposing || ["Control", "Shift", "Meta", "Alt"].includes(event.key)) return;
            assign(combination(event));
        });
        if (isVolumeCommand(command)) input.addEventListener("wheel", event => {
            const code = wheelCombination(event);
            // Scrolling past this field must not accidentally reassign it.
            if (!code || document.activeElement !== input) return;
            event.preventDefault();
            assign(code);
        }, {passive: false});
        label.append(text, input);
        list.append(label);
    }
    document.getElementById("shortcutReset")?.addEventListener("click", () => {
        resetShortcuts();
        status.textContent = "";
        refreshShortcutLabels();
    });
    refreshShortcutLabels();
}
