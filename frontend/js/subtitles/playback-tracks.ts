import { setAnalysisTrack } from "../japanese/backend-analysis.js";
import { getSubtitleDisplayText } from "./display-text.js";
import { buildApiUrl } from "../core/api.js";
import { overlay, video } from "../core/dom.js";
import { state } from "../core/state.js";
import { clearRuntimeWordStatuses } from "../highlighter/word-status-store.js";
import type { LibraryPlaybackPayload } from "../types/runtime-types.js";
import { toRuntimeSubtitleCues } from "./model.js";
import { parseSubtitleSource } from "./parse-subtitle-source.js";
import { renderSubtitles } from "./sidebar-render.js";
import { renderSubtitleOverlay } from "./subtitles.js";
import { setVobSub } from "./vobsub-overlay.js";

type Tracks = Pick<LibraryPlaybackPayload, "subtitleUrl" | "vobSubUrl" | "preferVobSub" | "subtitleFileId">;
type TextSource = File | string;

let active: AbortController | undefined;
let noTracksFor = "";
export const sourceWithoutExternalSubtitles = () => noTracksFor;

async function readText(input: TextSource, signal: AbortSignal) {
    if (typeof input !== "string") return input.text();
    const response = await fetch(buildApiUrl(input), { signal });
    if (!response.ok) throw new Error(`Subtitle request failed: ${response.status}`);
    return response.text();
}

function replaceCues(cues: typeof state.subtitles) {
    state.subtitles = cues;
    setAnalysisTrack(cues.flatMap(({ text }) => [text, getSubtitleDisplayText(text)]));
    state.lastRuntimeSubtitleText = "";
    state.runtimePrefetchAllRunId += 1;
    state.runtimeHighlightPrefetchReady = false;
    clearRuntimeWordStatuses();
    renderSubtitles();
    renderSubtitleOverlay({ overlay, text: "" });
    document.dispatchEvent(new Event("subtitle-track-changed"));
}

export async function loadSubtitleTracks(input: Tracks | File = {}, targetSrc = video.src) {
    active?.abort();
    active = new AbortController();
    const { signal } = active;
    const tracks = "text" in input ? {} : input;
    const text = "text" in input ? input : tracks.subtitleUrl;
    // Never infer absence from an empty cue list: it is also empty during loading,
    // on errors, and for bitmap subtitles. Bind the decision to this exact video.
    noTracksFor = !text && !tracks.vobSubUrl && !tracks.subtitleFileId ? targetSrc : "";
    const refresh = setVobSub(tracks.vobSubUrl, Boolean(text), tracks.preferVobSub);
    state.currentLibrarySubtitleFileId = null;
    replaceCues([]);
    if (!text) return tracks.vobSubUrl ? "bitmap" : "none";

    try {
        const source = await readText(text, signal);
        if (signal.aborted) return "cancelled";
        const filename = typeof text === "string" ? text : text.name;
        const parsed = await parseSubtitleSource({ source, filename, format: "unknown" });
        if (signal.aborted) return "cancelled";
        const cues = toRuntimeSubtitleCues(parsed.cues);
        if (cues.length) {
            state.currentLibrarySubtitleFileId = typeof text === "string" ? text.match(/\/library\/file\/(\d+)$/)?.[1] ?? null : null;
            replaceCues(cues);
        }
        refresh?.(Boolean(cues.length));
        return cues.length ? "text" : "empty";
    } catch (error) {
        if (signal.aborted) return "cancelled";
        refresh?.(false);
        throw error;
    }
}
