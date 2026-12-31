import { AnkiMediaSnapshot } from "../anki/media-snapshot.js";

import { buildSubtitleContextSelection } from "../subtitles/context-selection.js";

export interface CandidateCue { start: number; end: number; text: string; }

export interface CandidateContext {
    cues: CandidateCue[];
    anchor: number;
    start: number;
    end: number;
    startOffset: number;
    endOffset: number;
}

export function captureCandidateContext(snapshot: AnkiMediaSnapshot, cues: CandidateCue[], start: number, end: number): CandidateContext {
    if (snapshot.currentIdx === undefined) throw new Error("Missing subtitle");
    return {
        cues: cues.map(({ start, end, text }) => ({ start, end, text })),
        anchor: snapshot.currentIdx, start, end,
        startOffset: snapshot.audioStart - cues[start].start,
        endOffset: snapshot.audioEnd - cues[end].end,
    };
}

export function restoreCandidateContext(snapshot: AnkiMediaSnapshot, track: (CandidateCue & { legacyTrackIndex?: number })[]): CandidateContext | null {
    if (snapshot.context) return snapshot.context;
    // Snapshots without embedded context predate the chronological track. Interpret
    // their saved anchor and neighbours in the order used at capture, not today's UI.
    const cues = track[0]?.legacyTrackIndex === undefined ? track
        : [...track].sort((a, b) => a.legacyTrackIndex! - b.legacyTrackIndex!);
    const anchor = snapshot.currentIdx;
    if (anchor === undefined || !cues[anchor]) return null;
    // Old candidates retain their original snapshot until the user edits a boundary.
    for (let start = anchor; start >= 0; start--) {
        let text = "";
        for (let end = start; end < cues.length; end++) {
            text += (end > start ? " " : "") + cues[end].text;
            if (text.length > snapshot.combinedText.length) break;
            if (end >= anchor && text === snapshot.combinedText) {
                return captureCandidateContext(snapshot, cues, start, end);
            }
        }
        if (cues.slice(start, anchor + 1).map((cue) => cue.text).join(" ").length > snapshot.combinedText.length) break;
    }
    return null;
}

export function candidateContextSnapshot(snapshot: AnkiMediaSnapshot, context: CandidateContext, start: number, end: number): AnkiMediaSnapshot {
    if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > context.anchor || end < context.anchor || end >= context.cues.length) {
        throw new Error("Invalid candidate context range");
    }
    const selection = buildSubtitleContextSelection(context.cues, context.anchor, context.anchor - start, end - context.anchor)!;
    const combinedText = selection.text;
    const audioStart = Math.max(0, selection.startTime + context.startOffset);
    const endTime = selection.endTime + context.endOffset;
    const audioEnd = endTime > audioStart ? endTime : audioStart + 0.5;
    return { ...snapshot, combinedText, audioStart, audioEnd,
        imageSubtitleText: snapshot.imageSubtitleText ? combinedText : "",
        imageSubtitleCues: snapshot.imageSubtitleText ? context.cues.slice(start, end + 1).map((cue) => ({
            start: cue.start + (snapshot.imageSubtitleDelay || 0),
            end: cue.end + (snapshot.imageSubtitleDelay || 0), text: cue.text
        })) : [],
        context: { ...context, start, end } };
}
