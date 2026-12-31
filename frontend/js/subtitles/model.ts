export type SubtitleFormat = "srt" | "vtt" | "ass" | "ssa" | "unknown";

export type SubtitleWritingMode = "horizontal-tb" | "vertical-rl" | "vertical-lr";

export interface SubtitleLayout {
    writingMode?: SubtitleWritingMode;
    alignment?: number;
    positionX?: number;
    positionY?: number;
    playResX?: number;
    playResY?: number;
}

export interface SubtitleCue extends SubtitleLayout {
    legacyTrackIndex?: number;
    id: string;
    startTime: number;
    endTime: number;
    text: string;
    format?: SubtitleFormat;
    rawText?: string;
    layer?: number;
    style?: string;
    metadata?: Readonly<Record<string, unknown>>;
}

export interface SubtitleReading {
    offset: number;
    word: string;
}

export interface RuntimeSubtitleCue extends SubtitleLayout {
    legacyTrackIndex?: number;
    readings?: () => SubtitleReading[];
    start: number;
    end: number;
    text: string;
    layer?: number;
    style?: string;
    [key: string]: unknown;
}

export function toRuntimeSubtitleCue(cue: SubtitleCue): RuntimeSubtitleCue {
    return {
        ...(cue.legacyTrackIndex === undefined ? {} : { legacyTrackIndex: cue.legacyTrackIndex }),
        start: cue.startTime,
        end: cue.endTime,
        text: cue.text,
        layer: cue.layer,
        style: cue.style,
        writingMode: cue.writingMode,
        alignment: cue.alignment,
        positionX: cue.positionX,
        positionY: cue.positionY,
        playResX: cue.playResX,
        playResY: cue.playResY,
    };
}

export function toRuntimeSubtitleCues(cues: readonly SubtitleCue[]): RuntimeSubtitleCue[] {
    return cues.map(toRuntimeSubtitleCue);
}
