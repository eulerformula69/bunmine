import { t } from "../core/translate.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";
import { ApiPayload } from "../types/api.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";

export interface FragmentResult extends ApiPayload {
    tracks?: { index: string; language: string; title: string; position: number }[];
    chooseTrack?: boolean;
    multipleStreams?: boolean;
    requestId: number;
    audio: string;
    model: string;
    text: string;
    trackIndex: string;
}

let serial = 0;
export async function fetchFragment(start: number, end: number, recognize: boolean, signal: AbortSignal,
    trackIndex?: string, video?: HTMLVideoElement) {
    const tracks = (video as { audioTracks?: ArrayLike<{ enabled: boolean }> } | undefined)?.audioTracks;
    const enabledTracks = Array.from(tracks || []).map((track, i) => track.enabled ? i : -1).filter(i => i >= 0);
    const enabled = enabledTracks.length === 1 ? enabledTracks[0] : undefined;
    const playingTrack = enabled;
    const source = getCurrentVideoPayload();
    if (!source) throw new Error("Сначала загрузите видео");
    const requestId = ++serial;
    const { response, data } = await apiJson<FragmentResult>("/asr-fragment", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...source, start, end, recognize, requestId, trackIndex, playingTrack, trackCount: tracks?.length || undefined })
    });
    if (response.status === 409) throw new Error(t("fragOccupied"));
    if (!response.ok || data.error) throw new Error(getApiErrorMessage(data));
    if (data.requestId !== requestId || JSON.stringify(source) !== JSON.stringify(getCurrentVideoPayload())) {
        throw new Error("Видео изменилось");
    }
    if (!data.chooseTrack && (!/^\d+$/.test(data.trackIndex) || (trackIndex && data.trackIndex !== trackIndex))) {
        throw new Error(t("fragChoose"));
    }
    return data;
}
