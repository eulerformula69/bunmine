import { playbackVersion, selectedAudioTrack } from "../video/playback-source.js";
import { t } from "../core/translate.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";
import { ApiPayload } from "../types/api.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";

export interface FragmentResult extends ApiPayload {
    tracks?: { index: string; language: string; title: string; position: number }[];
    chooseTrack?: boolean;
    multipleStreams?: boolean;
    requestId: number;
    sourceVersion: string;
    modelVersion: string;
    language: string;
    start: number;
    end: number;
    model: string;
    text: string;
    trackIndex: string;
    breakOffsets?: number[]; // Unicode code point offsets in text.
}

let serial = 0;
export async function fetchFragment(start: number, end: number, recognize: boolean, signal: AbortSignal,
    trackIndex?: string, video?: HTMLVideoElement) {
    trackIndex ??= selectedAudioTrack();
    const tracks = (video as { audioTracks?: ArrayLike<{ enabled: boolean }> } | undefined)?.audioTracks;
    const enabledTracks = Array.from(tracks || []).map((track, i) => track.enabled ? i : -1).filter(i => i >= 0);
    const playingTrack = enabledTracks.length === 1 ? enabledTracks[0] : undefined;
    const source = getCurrentVideoPayload();
    if (!source) throw new Error("Сначала загрузите видео");
    const requestId = ++serial;
    const { response, data } = await apiJson<FragmentResult>("/asr-fragment", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...source, sourceVersion: playbackVersion(), start, end, recognize,
            requestId, trackIndex, playingTrack, trackCount: tracks?.length || undefined })
    });
    if (response.status === 409) throw new Error(t("fragOccupied"));
    if (!response.ok || data.error) throw new Error(getApiErrorMessage(data));
    if (data.requestId !== requestId || JSON.stringify(source) !== JSON.stringify(getCurrentVideoPayload())) {
        throw new Error("Видео изменилось");
    }
    if (data.start !== start || data.end !== end) throw new Error(t("fragStale"));
    if (!data.chooseTrack && (!/^\d+$/.test(data.trackIndex) || (trackIndex && data.trackIndex !== trackIndex))) {
        throw new Error(t("fragChoose"));
    }
    return data;
}


// Keep at most one decoded clip in memory. A single stream needs no audio copy.
let recent: { key: string; blob: Blob } | undefined;

export async function listeningAudio(data: FragmentResult, signal: AbortSignal): Promise<Blob | undefined> {
    if (!data.multipleStreams) return;
    const { start, end, trackIndex, sourceVersion } = data;
    const body = JSON.stringify({ ...getCurrentVideoPayload(), start, end, trackIndex, sourceVersion });
    if (recent?.key === body) return recent.blob;
    const response = await fetch("/fragment-audio", {
        method: "POST", signal, body, headers: { "Content-Type": "application/json" }
    });
    if (!response.ok || !response.headers.get("Content-Type")?.startsWith("audio/wav")) {
        throw new Error(t("fragAudioFailed"));
    }
    const blob = await response.blob();
    signal.throwIfAborted();
    recent = { key: body, blob };
    return blob;
}
