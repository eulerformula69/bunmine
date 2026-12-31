import { getHighlightWordFieldNames, getHighlightDeckNames, requestHighlightRefresh } from "../core/anki-highlight-settings.js";
import { logger } from "../core/logger.js";
import { ApiPayload } from "../types/api.js";

import { AnkiRuntimeWordInfo,ankiRuntimeWordStatusMap,AnkiWordStatus,clearRuntimeWordStatuses,knownAnkiWordsLoadedState,knownBasicWordsLoadedState,normalizeHighlightWord,pickBetterStatus,updateRuntimeKnownAnkiWords } from "./word-status-store.js";

import { apiJson } from "../core/api.js";

import { rerenderCurrentSubtitleWithAnkiHighlighter } from "./anki-highlighter.js";

export interface KnownAnkiWordsPayload extends ApiPayload {
    data?: {
        words?: Record<string, AnkiRuntimeWordInfo>;
    };
}

export interface KnownWordsPayload extends ApiPayload {
    words?: unknown[];
}

export interface KnownAnkiRefreshNotePayload extends ApiPayload {
    words?: unknown[];
    status?: AnkiWordStatus;
    readings?: Record<string, Record<string, AnkiWordStatus>>;
    noteId?: string | number;
    updatedAt?: string;
}

export { getHighlightWordFieldNames, getHighlightDeckNames } from "../core/anki-highlight-settings.js";


export function escapeAnkiSearchValue(value: unknown): string {
    return String(value || "")
        .replace(/\\/g, "\\\\")
        .replace(/"/g, '\\"');
}

export function buildCurrentDeckQuery() {
    const deckNames = getHighlightDeckNames();

    return deckNames
        .map((deck) => `deck:"${escapeAnkiSearchValue(deck)}"`)
        .join(" OR ");
}

export async function loadKnownBasicWords({ force = false } = {}) {
    if (knownBasicWordsLoadedState.value && !force) return;

    try {
        const { response, data } = await apiJson<KnownWordsPayload>("/known-basic-words");

        if (!response.ok || data.error) {
            throw new Error(String(data.error || "Known basic words load failed"));
        }

        const words = Array.isArray(data.words) ? data.words : [];

        for (const rawWord of words) {
            const word = normalizeHighlightWord(rawWord);
            if (!word) continue;

            const prev = ankiRuntimeWordStatusMap.get(word);

            ankiRuntimeWordStatusMap.set(word, {
                ...(prev || {}),
                status: pickBetterStatus(prev?.status, "mature"),
                source: "known-basic"
            });
        }

        knownBasicWordsLoadedState.value = true;
        logger.info(`Known basic words loaded: ${words.length}`);
    } catch (err) {
        logger.warn("Known basic words load failed:", err);
    }
}

function mergeReadings(previous?: AnkiRuntimeWordInfo["readingStatuses"], next?: AnkiRuntimeWordInfo["readingStatuses"]) {
    if (!next) return previous;
    const merged = { ...previous };
    for (const [reading, status] of Object.entries(next)) {
        merged[reading] = pickBetterStatus(merged[reading], status);
    }
    return Object.keys(merged).length ? merged : undefined;
}

export async function loadKnownAnkiWords({ force = false } = {}) {
    if (knownAnkiWordsLoadedState.value && !force) return;

    try {
        const { response, data } = await apiJson<KnownAnkiWordsPayload>("/known-anki-words?view=player");

        if (!response.ok || data.error) {
            throw new Error(String(data.error || "Known Anki words load failed"));
        }

        const words = data?.data?.words && typeof data.data.words === "object"
            ? data.data.words
            : {};

        let loadedCount = 0;

        for (const [rawWord, rawInfo] of Object.entries(words)) {
            const word = normalizeHighlightWord(rawWord);
            if (!word) continue;

            const info = rawInfo && typeof rawInfo === "object" ? rawInfo as AnkiRuntimeWordInfo : {};
            const status = info.status || "unknown";
            const prev = ankiRuntimeWordStatusMap.get(word);

            ankiRuntimeWordStatusMap.set(word, {
                ...(prev || {}),
                ...info,
                readingStatuses: mergeReadings(prev?.readingStatuses, info.readingStatuses),
                status: pickBetterStatus(prev?.status, status),
                source: prev?.source === "known-basic" ? "known-basic" : "known-anki"
            });

            loadedCount += 1;
        }

        knownAnkiWordsLoadedState.value = true;
        logger.info(`Known Anki words loaded: ${loadedCount}`);
    } catch (err) {
        logger.warn("Known Anki words load failed:", err);
    }
}

export async function loadHighlightWordIndexes({ force = false } = {}) {
    if (document.documentElement.hasAttribute("data-lan")) return;
    // Independent indexes may load concurrently; both must finish before i+N is reliable.
    await Promise.all([loadKnownAnkiWords({ force }), loadKnownBasicWords({ force })]);
}

export async function checkKnownAnkiWordsStaleOnPlayerOpen({ silent = true } = {}) {

    try {
        const { response, data } = await apiJson("/known-anki-words/stale-check", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ context: "player" })
        });

        if (!response.ok || data?.error) {
            throw new Error(String(data?.error || "Anki highlight stale-check failed"));
        }

        if (!data?.skipped) {
            clearRuntimeWordStatuses();
            await loadHighlightWordIndexes({ force: true });
        }

        if (!silent) {
            logger.info("Anki highlight player stale-check:", data);
        }

        return data;
    } catch (err) {
        logger.warn("Anki highlight player stale-check failed:", err);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export function chunkArray<T>(items: T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let i = 0; i < items.length; i += size) {
        chunks.push(items.slice(i, i + size));
    }
    return chunks;
}

export async function refreshKnownAnkiWordsFromAnki({ fullRebuild = false } = {}) {
    const data = await requestHighlightRefresh({ fullRebuild });

    clearRuntimeWordStatuses();
    await loadHighlightWordIndexes({ force: true });

    return data;
}

export async function refreshKnownAnkiWordFromNote({
    noteId,
    word = "",
    wordFields = null
}: {
    noteId?: string | number;
    word?: string;
    wordFields?: string[] | null;
} = {}) {
    const ankiUrl = (document.getElementById("ankiUrl") as HTMLInputElement | null)?.value?.trim();
    const fields = Array.isArray(wordFields) && wordFields.length
        ? wordFields
        : getHighlightWordFieldNames();

    if (!ankiUrl) {
        throw new Error("Set AnkiConnect URL first.");
    }
    if (!noteId && !word) {
        throw new Error("noteId or word is required.");
    }

    const { response, data } = await apiJson<KnownAnkiRefreshNotePayload>("/known-anki-words/refresh-note", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            ankiUrl,
            noteId,
            word,
            wordFields: fields
        })
    });

    if (!response.ok || data?.error) {
        throw new Error(String(data?.error || "Failed to refresh Anki highlight word"));
    }

    for (const raw of data.words || [word]) {
        const previous = ankiRuntimeWordStatusMap.get(normalizeHighlightWord(raw));
        updateRuntimeKnownAnkiWords([raw], data.status, {
            noteId: data.noteId,
            lastCheckedAt: data.updatedAt,
            locked: data.status === "mature",
            readingStatuses: mergeReadings(previous?.readingStatuses, data.readings?.[String(raw)])
        });
    }

    knownAnkiWordsLoadedState.value = false;
    rerenderCurrentSubtitleWithAnkiHighlighter();

    return data;
}
