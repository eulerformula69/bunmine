import { overlay } from "../core/dom.js";

import { getPrimarySubtitleIndex } from "../subtitles/timing.js";

export function getSubtitleIndexFromSelection(selection = window.getSelection()) {
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) {
        return -1;
    }

    const anchorNode = selection.anchorNode;
    const focusNode = selection.focusNode;
    const anchorElement = anchorNode?.nodeType === Node.TEXT_NODE
        ? anchorNode.parentElement
        : anchorNode as Element | null;
    const focusElement = focusNode?.nodeType === Node.TEXT_NODE
        ? focusNode.parentElement
        : focusNode as Element | null;

    const sidebarSubtitle = anchorElement?.closest?.(".subtitle[data-index], .candidate-cue[data-index]")
        || focusElement?.closest?.(".subtitle[data-index], .candidate-cue[data-index]");

    if (sidebarSubtitle) {
        const idx = Number((sidebarSubtitle as HTMLElement).dataset.index);
        return Number.isInteger(idx) ? idx : -1;
    }

    const lineSelector = ".subtitle-overlay-line[data-subtitle-index]";
    const line = anchorElement?.closest?.(lineSelector) || focusElement?.closest?.(lineSelector);
    const index = Number(line?.getAttribute("data-subtitle-index"));
    if (Number.isInteger(index)) return index;

    return overlay?.contains(anchorElement) || overlay?.contains(focusElement) ? getPrimarySubtitleIndex() : -1;
}
