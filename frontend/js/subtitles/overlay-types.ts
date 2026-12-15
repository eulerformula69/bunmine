import { RuntimeSubtitleCue } from "./model.js";
import { SubtitleComprehensionHighlighter } from "./comprehension-level.js";
import { AnkiTextMatch, AnkiWordStatus } from "../highlighter/word-status-store.js";
import { SubtitleHighlightStatus, SubtitleHighlightStatusSetting } from "../highlighter/subtitles-highlighter.js";

export interface SubtitleOverlayHighlighter extends SubtitleComprehensionHighlighter {
    diagnoseVocabulary?: (text: string) => ReturnType<typeof import("../highlighter/anki-highlighter.js").diagnoseSubtitleVocabulary>;
    canAnalyze?: (text: string) => boolean;
    enabled?: boolean;
    statusSettings?: Partial<Record<SubtitleHighlightStatus, SubtitleHighlightStatusSetting>>;
    getStatusForTextToken?: (text: string) => AnkiWordStatus;
    findMatchesInText?: (text: string) => AnkiTextMatch[];
    findParticleSpans?: (text: string) => { start: number; end: number }[];
}

export interface SubtitleOverlayOptions {
    overlay: HTMLElement | null;
    cues?: RuntimeSubtitleCue[];
    cueIndices?: number[];
    texts?: string[];
    text?: string;
    highlighter?: SubtitleOverlayHighlighter | null;
}
