import { getSubtitleDisplayText } from "./display-text.js";
import type { SubtitleOverlayHighlighter } from "./overlay-types.js";
import type { SubtitleComprehensionLevel } from "./comprehension-level.js";
import { RuntimeSubtitleCue } from "./model.js";

export interface SubtitleRenderModel {
    index: number;
    start: number;
    end: number;
    text: string;
    active: boolean;
}

export function buildSubtitleRenderModel(
    cue: RuntimeSubtitleCue,
    index: number,
    currentTime: number,
    delaySeconds: number
): SubtitleRenderModel {
    const adjustedTime = currentTime - delaySeconds;

    return {
        index,
        start: cue.start + delaySeconds,
        end: cue.end + delaySeconds,
        text: cue.text,
        active: adjustedTime >= cue.start && adjustedTime <= cue.end
    };
}

export interface SubtitleFrameEntry {
    index: number;
    cue?: RuntimeSubtitleCue;
    text: string;
}

export function resolveSubtitleEntry(
    entry: SubtitleFrameEntry,
    highlighter: SubtitleOverlayHighlighter | null,
    levelFor: (text: string, highlighter: SubtitleOverlayHighlighter | null) => SubtitleComprehensionLevel | null,
    allowed: (level: SubtitleComprehensionLevel) => boolean
) {
    const display = getSubtitleDisplayText(entry.text);
    const ready = display && highlighter?.canAnalyze?.(display) !== false;
    const level = ready ? levelFor(display, highlighter) : null;
    return { display, level, visible: Boolean(display && (!level || allowed(level))) };
}
