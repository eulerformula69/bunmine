import { addCardToDeck,addKnownBasicBtn,overlay } from "../core/dom.js";

import { addWordToKnownBasic } from "./controllers.js";

import { state } from "../core/state.js";

import { candidatePanel,captureSelectedCandidate } from "./candidate-bindings.js";

import { candidateCaptureHotkey } from "./candidate-model.js";

import { shouldHandlePlayerHotkey } from "./hotkeys.js";

import { getCleanSelectedText,hideAddKnownBasicButton,showAddKnownBasicButtonForSelection } from "./ui.js";

import { getSubtitleIndexFromSelection } from "./selection-model.js";

import { bindSelectionButtonAction } from "./selection-button.js";

bindSelectionButtonAction(addKnownBasicBtn, async () => {
    await addWordToKnownBasic(state.selectedKnownBasicWord);
});

bindSelectionButtonAction(addCardToDeck, captureSelectedCandidate);

document.addEventListener("keydown", (event) => {
    if (!candidateCaptureHotkey(event) || !shouldHandlePlayerHotkey(event)) return;
    event.preventDefault();
    void captureSelectedCandidate();
});

document.addEventListener("mousedown", (e) => {
    if (
        document.getElementById("selectionActions")?.contains(e.target as Node) ||
        addKnownBasicBtn?.contains(e.target as Node) ||
        addCardToDeck?.contains(e.target as Node)
    ) {
        return;
    }

    const selection = window.getSelection();

    if (!selection || selection.isCollapsed) {
        hideAddKnownBasicButton();
    }
});

document.addEventListener("selectionchange", () => {
    const selection = window.getSelection();

    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        candidatePanel.selectionCleared();
        hideAddKnownBasicButton();
        return;
    }

    const anchorNode = selection.anchorNode;
    const focusNode = selection.focusNode;

    const anchorElement = anchorNode?.nodeType === Node.TEXT_NODE
        ? anchorNode.parentElement
        : anchorNode;

    const focusElement = focusNode?.nodeType === Node.TEXT_NODE
        ? focusNode.parentElement
        : focusNode;

    const isSubtitleSelection =
        overlay?.contains(anchorElement) ||
        overlay?.contains(focusElement) || getSubtitleIndexFromSelection(selection) >= 0;

    if (document.querySelector("#fragment:not([hidden])") || !isSubtitleSelection) {
        candidatePanel.selectionCleared();
        hideAddKnownBasicButton();
        return;
    }


    requestAnimationFrame(() => {
        if (document.querySelector("#fragment:not([hidden])")) return;
        showAddKnownBasicButtonForSelection();
        candidatePanel.armAutoAcquire(getCleanSelectedText());
    });
});
