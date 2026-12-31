import { apiJson, getApiErrorMessage } from "../core/api.js";
import { ApiPayload } from "../types/api.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";

export interface FragmentResult extends ApiPayload {
    requestId: number;
    audio: string;
    model: string;
    text: string;
    trackIndex: string;
}

let serial = 0;
export async function fetchFragment(start: number, end: number, recognize: boolean, signal: AbortSignal) {
    const source = getCurrentVideoPayload();
    if (!source) throw new Error("Сначала загрузите видео");
    const requestId = ++serial;
    const { response, data } = await apiJson<FragmentResult>("/asr-fragment", {
        method: "POST", signal, headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...source, start, end, recognize, requestId })
    });
    if (!response.ok || data.error) throw new Error(getApiErrorMessage(data));
    if (data.requestId !== requestId || JSON.stringify(source) !== JSON.stringify(getCurrentVideoPayload())) {
        throw new Error("Видео изменилось");
    }
    return data;
}
