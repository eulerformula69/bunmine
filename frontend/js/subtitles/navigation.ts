import { RuntimeSubtitleCue } from "./model.js";

const GROUP_TOLERANCE = 0.02;
const RESTART_THRESHOLD = 0.25;

type StartGroup = { start: number; end: number; index: number };

export function getSubtitleStartGroups(cues: RuntimeSubtitleCue[]): StartGroup[] {
    // ASS files can contain separately authored blocks (dialogue, OP, ED).
    // Navigate on the timeline, but return the caller's original cue index.
    const entries = cues.map(({ start, end }, index) => ({ start, end, index }))
        .sort((a, b) => a.start - b.start);
    const groups: StartGroup[] = [];
    for (const entry of entries) {
        const last = groups[groups.length - 1];
        if (!last || entry.start > last.start + GROUP_TOLERANCE) groups.push(entry);
        else last.end = Math.max(last.end, entry.end);
    }
    return groups;
}

export function findSubtitleIndexForOffset(
    cues: RuntimeSubtitleCue[],
    currentTime: number,
    offset: number,
    previousBehavior: "restart" | "skip-active" = "restart"
): number {
    return subtitleStep(cues, currentTime, offset, previousBehavior).index;
}

export function subtitleStep(
    cues: RuntimeSubtitleCue[],
    currentTime: number,
    offset: number,
    previousBehavior: "restart" | "skip-active" = "restart"
) {
    if (!cues.length || !Number.isFinite(currentTime)) return { index: -1, step: 0 };

    const groups = getSubtitleStartGroups(cues);
    const next = groups.findIndex((group) => group.start > currentTime + GROUP_TOLERANCE);
    if (offset > 0) {
        if (next === -1) return { index: groups[groups.length - 1].index, step: 0 };
        return { index: groups[next].index, step: 1 };
    }

    const current = next === -1 ? groups.length - 1 : next - 1;
    if (current < 0) return { index: groups[0].index, step: 0 };
    const group = groups[current];
    // Keyboard Left restarts a line, then steps back on a second press.
    // The sidebar's Previous button goes directly to the preceding line.
    if (currentTime - group.start > RESTART_THRESHOLD
        && (previousBehavior === "restart" || currentTime > group.end)) return { index: group.index, step: 0 };
    if (current === 0) return { index: group.index, step: 0 };
    return { index: groups[current - 1].index, step: -1 };
}

export function findSubtitleIndexForPlaybackTime(
    cues: RuntimeSubtitleCue[],
    currentTime: number,
    delaySeconds: number
): number {
    const time = currentTime - delaySeconds;
    if (!Number.isFinite(time)) return -1;
    let active = -1;
    let next = -1;
    cues.forEach((cue, index) => {
        if (time >= cue.start && time <= cue.end) {
            if (active < 0 || cue.start < cues[active].start) active = index;
        } else if (cue.start > time && (next < 0 || cue.start < cues[next].start)) {
            next = index;
        }
    });
    return active < 0 ? next : active;
}
