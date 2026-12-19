export type AnkiWordStatus = "mature" | "young" | "learning" | "new" | "suspended" | "unknown";

export interface AnkiRuntimeWordInfo {
    status?: AnkiWordStatus;
    readingStatuses?: Record<string, AnkiWordStatus>;
    source?: "known-basic" | "known-anki";
    noteId?: string | number;
    lastCheckedAt?: string;
    locked?: boolean;
    [key: string]: unknown;
}

export interface AnkiCardInfo {
    queue?: number;
    type?: number;
    interval?: number;
    ivl?: number;
}

export interface AnkiTextMatch {
    start: number;
    end: number;
    status: AnkiWordStatus;
}

class RuntimeStatusMap extends Map<string, AnkiRuntimeWordInfo> {
    revision = 0;

    override set(key: string, value: AnkiRuntimeWordInfo) {
        this.revision++;
        return super.set(key, value);
    }

    override clear() {
        this.revision++;
        super.clear();
    }

    override delete(key: string) {
        this.revision++;
        return super.delete(key);
    }
}

export const ankiRuntimeWordStatusMap = new RuntimeStatusMap();

export const knownBasicWordsLoadedState = { value: false };

export const knownAnkiWordsLoadedState = { value: false };

export function clearRuntimeWordStatuses() {
    ankiRuntimeWordStatusMap.clear();
    knownBasicWordsLoadedState.value = false;
    knownAnkiWordsLoadedState.value = false;
}

export function getCardStatus(card: AnkiCardInfo): AnkiWordStatus {
    if (card.queue === -1) return "suspended";
    if (card.type === 0) return "new";
    if (card.type === 1 || card.queue === 1 || card.queue === 3) return "learning";

    const interval = Number(card.interval ?? card.ivl ?? 0);
    if (interval >= 21) return "mature";

    return "young";
}

export function pickBetterStatus(oldStatus: AnkiWordStatus | undefined, newStatus: AnkiWordStatus): AnkiWordStatus {
    const priority = {
        mature: 5,
        young: 4,
        learning: 3,
        new: 2,
        suspended: 1,
        unknown: 0
    };

    if (!oldStatus) return newStatus;
    return priority[newStatus] > priority[oldStatus] ? newStatus : oldStatus;
}

export function updateRuntimeKnownAnkiWords(words: unknown[], status: AnkiWordStatus | undefined, extraInfo: Partial<AnkiRuntimeWordInfo> = {}) {
    const normalizedStatus = status || "unknown";

    for (const rawWord of words || []) {
        const word = normalizeHighlightWord(rawWord);

        if (!word) continue;

        const prev = ankiRuntimeWordStatusMap.get(word);

        ankiRuntimeWordStatusMap.set(word, {
            ...(prev || {}),
            ...extraInfo,
            status: pickBetterStatus(prev?.status, normalizedStatus),
            source: prev?.source === "known-basic" ? "known-basic" : "known-anki"
        });
    }
}

export function katakanaToHiragana(value: string): string {
    return value.replace(/[ァ-ヶ]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0x60));
}

export function normalizeHighlightWord(value: unknown): string {
    const text = String(value || "")
        .normalize("NFKC")
        .replace(/<[^>]*>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    return katakanaToHiragana(text);
}

export function addRuntimeKnownBasicWord(word: string) {
    const normalized = normalizeHighlightWord(word);

    if (!normalized) return;

    const prev = ankiRuntimeWordStatusMap.get(normalized);

    ankiRuntimeWordStatusMap.set(normalized, {
        ...(prev || {}),
        status: pickBetterStatus(prev?.status, "mature"),
        source: "known-basic"
    });
}
