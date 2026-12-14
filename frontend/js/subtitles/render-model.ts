import { areSubtitleAnnotationsVisible, getSubtitleDisplayText } from "./display-text.js";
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
    paintBitmap?: () => void;
}

export function subtitlePresentation() {
    const input = typeof document === "undefined" ? null :
        document.querySelector<HTMLInputElement>("#originalSubtitleStyle");
    return { original: input?.checked !== false, annotations: areSubtitleAnnotationsVisible() };
}

export function resolveSubtitleEntry(
    entry: SubtitleFrameEntry,
    policy: ReturnType<typeof subtitlePresentation>,
    highlighter: SubtitleOverlayHighlighter | null,
    levelFor: (text: string, highlighter: SubtitleOverlayHighlighter | null) => SubtitleComprehensionLevel,
    allowed: (level: SubtitleComprehensionLevel) => boolean
) {
    // Without a transcription the picture is the only available representation.
    const pictureOnly = Boolean(entry.paintBitmap && !entry.cue);
    const display = getSubtitleDisplayText(entry.text, policy.annotations);
    const ready = display && highlighter?.canAnalyze?.(display) !== false;
    const level = ready ? levelFor(display, highlighter) : null;
    const visible = Boolean(pictureOnly || (display && (!level || allowed(level))));
    const bitmap = pictureOnly || (policy.original && policy.annotations);
    return {
        display, level, visible,
        paintBitmap: bitmap ? entry.paintBitmap : undefined,
        style: policy.original && (!entry.paintBitmap || bitmap) ? entry.cue : undefined
    };
}
