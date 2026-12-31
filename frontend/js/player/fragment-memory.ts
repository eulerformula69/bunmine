import type { FragmentResult } from "./fragment-api.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";

const key = "bunmine.fragment.draft.v1";

export interface SavedFragment {
    source: string;
    sourceVersion: string;
    trackIndex: string;
    startMs: number;
    endMs: number;
    text: string;
    origin: "manual" | "edited" | "asr";
    model: string;
    modelVersion: string;
    language: string;
}

function read(): SavedFragment | undefined {
    try {
        const value = JSON.parse(window.sessionStorage.getItem(key) || "null");
        if (value && ["edited","manual"].includes(value.origin) && typeof value.text === "string"
            && value.text.trim() && typeof value.sourceVersion === "string" && value.sourceVersion
            && /^\d+$/.test(value.trackIndex) && Number.isSafeInteger(value.startMs)
            && Number.isSafeInteger(value.endMs) && value.startMs >= 0
            && value.endMs - value.startMs >= 250 && value.endMs - value.startMs <= 15000) return value;
    } catch { /* Storage is optional. */ }
}

export function sameClip(a: SavedFragment, b: SavedFragment) {
    return a.source === b.source && a.sourceVersion === b.sourceVersion && a.trackIndex === b.trackIndex
        && a.startMs === b.startMs && a.endMs === b.endMs;
}

export function matches(saved: SavedFragment, data: FragmentResult) {
    return saved.source === JSON.stringify(getCurrentVideoPayload()) && saved.sourceVersion === data.sourceVersion
        && saved.trackIndex === data.trackIndex && saved.startMs === Math.round(data.start*1000)
        && saved.endMs === Math.round(data.end*1000) && (saved.origin !== "asr" ||
            (saved.language === data.language && saved.modelVersion === data.modelVersion));
}

export function fragmentMemory() {
    let machine: SavedFragment | undefined;
    let draft = read();
    let undo: SavedFragment | undefined;
    const belongs = (slot?: SavedFragment) => slot?.source === JSON.stringify(getCurrentVideoPayload());
    function persist(value?: SavedFragment) {
        draft = value;
        try {
            if (value) window.sessionStorage.setItem(key,JSON.stringify(value));
            else window.sessionStorage.removeItem(key);
        } catch { /* Keep the tab's in-memory slot if storage is unavailable. */ }
    }
    return {
        otherDraft: () => !!draft && !belongs(draft),
        last: () => belongs(machine) ? machine : undefined,
        draft: () => belongs(draft) ? draft : undefined,
        previous: () => belongs(undo) ? undo : undefined,
        discardMachine() { machine = undefined; },
        clear() {
            undo = undefined;
            persist();
        },
        undo() {
            if (!undo) return;
            persist(undo);
            undo = undefined;
        },
        remember(data: FragmentResult, text: string, origin: SavedFragment["origin"], newEdit: boolean) {
            if (!data.sourceVersion || !text.trim() || !getCurrentVideoPayload()) return;
            const value: SavedFragment = {
                source: JSON.stringify(getCurrentVideoPayload()), sourceVersion: data.sourceVersion,
                trackIndex: data.trackIndex, startMs: Math.round(data.start*1000), endMs: Math.round(data.end*1000),
                text, origin, model: origin === "manual" ? "" : data.model,
                modelVersion: data.modelVersion, language: data.language
            };
            if (origin === "asr") {
                if (data.modelVersion && data.language) machine = value;
                return;
            }
            if (newEdit && draft && (!sameClip(draft,value) || draft.text !== text)) {
                undo = belongs(draft) ? draft : undefined;
            }
            persist(value);
        }
    };
}
