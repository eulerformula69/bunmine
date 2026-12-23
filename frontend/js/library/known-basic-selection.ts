import { apiJson } from "../core/api.js";
import { showToast } from "../core/notifications.js";
import { getJapaneseAnalysisSync, prefetchJapaneseAnalysis } from "../japanese/backend-analysis.js";
import { clearRuntimeWordStatuses, addRuntimeKnownBasicWord } from "../highlighter/word-status-store.js";
import { createKnownBasicActions } from "../player/known-basic-actions.js";
import { bindSelectionButtonAction } from "../player/selection-button.js";
import { lt } from "./library-i18n.js";

/**
 * The library uses the same Sudachi dictionary-form and known-basic POST as the player.
 * Selection is scoped to the report: text highlighted in other UI elements is ignored.
 */
export function bindLibraryKnownBasicSelection(root: HTMLElement): () => void {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary";
    button.textContent = lt("addToKnownBasic");
    button.hidden = true;
    button.style.position = "fixed";
    button.style.zIndex = "10000";
    button.setAttribute("aria-label", lt("addToKnownBasic"));
    document.body.append(button);

    let selectedWord = "";
    let saving = false;
    const hide = () => { if (!saving) { button.hidden = true; selectedWord = ""; } };
    const actions = createKnownBasicActions({
        tokenize: async (text) => {
            await prefetchJapaneseAnalysis([text]);
            const analysis = getJapaneseAnalysisSync(text);
            if (!analysis?.complete) throw new Error("Incomplete Sudachi analysis");
            return analysis.tokens;
        },
        request: apiJson,
        translate: lt,
        toast: showToast,
        onUndo: async () => {
            clearRuntimeWordStatuses();
            document.dispatchEvent(new CustomEvent("library-known-basic-added"));
        },
        markMature: (word) => {
            addRuntimeKnownBasicWord(word);
            document.dispatchEvent(new CustomEvent("library-known-basic-added", { detail: { word } }));
        },
        hideButton: hide,
        clearSelection: () => window.getSelection()?.removeAllRanges(),
    });
    bindSelectionButtonAction(button, async () => {
        if (saving || !selectedWord) return;
        const word = selectedWord;
        saving = true;
        button.disabled = true;
        try {
            await actions.addWord(word);
        } finally {
            saving = false;
            button.disabled = false;
            hide();
        }
    });
    const onSelection = () => {
        if (saving) return;
        const selection = window.getSelection();
        if (!selection || selection.isCollapsed || !selection.rangeCount) { hide(); return; }
        const range = selection.getRangeAt(0);
        const common = range.commonAncestorContainer;
        const container = common.nodeType === Node.ELEMENT_NODE ? common as Element : common.parentElement;
        if (!container || !root.contains(container)) { hide(); return; }
        // Avoid adding filter labels, button text, etc. as vocabulary.
        if (!container.closest(".recommendation-sentence, .recommendation-word, .preparation-word, .preparation-example-text")) {
            hide();
            return;
        }
        const word = selection.toString().trim().replace(/\s+/g, " ");
        if (!word) { hide(); return; }
        const rect = range.getBoundingClientRect();
        selectedWord = word;
        button.hidden = false;
        const width = button.offsetWidth;
        const height = button.offsetHeight;
        button.style.left = `${Math.max(4, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 4))}px`;
        button.style.top = `${Math.max(4, Math.min(rect.bottom + 8, window.innerHeight - height - 4))}px`;
    };
    document.addEventListener("selectionchange", onSelection);
    const onOutsidePointer = (event: PointerEvent) => {
        if (!button.contains(event.target as Node) && !root.contains(event.target as Node)) hide();
    };
    document.addEventListener("pointerdown", onOutsidePointer);
    return () => {
        document.removeEventListener("selectionchange", onSelection);
        document.removeEventListener("pointerdown", onOutsidePointer);
        button.remove();
    };
}
