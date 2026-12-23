import { AnkiMediaSnapshot } from "../anki/media-snapshot.js";

import { MiningCandidate } from "./candidate-model.js";

import { t } from "../core/translate.js";

export function createCandidateCaptureController(options: {
    buildSnapshot(index: number, range?: { start: number; end: number }): AnkiMediaSnapshot;
    save(snapshot: AnkiMediaSnapshot): Promise<MiningCandidate>;
    saved(): Promise<void>;
}) {
    let saving = false;
    return async function captureCandidate(word: string, subtitleIndex: number, range?: { start: number; end: number }, recommendationId?: string): Promise<boolean> {
        if (saving) return false;
        if (!word.trim() || subtitleIndex < 0) throw new Error(t("candidateSelectWord"));
        saving = true;
        try {
            const snapshot = options.buildSnapshot(subtitleIndex, range);
            snapshot.selectedWord = word.trim();
            if (recommendationId) snapshot.recommendationId = recommendationId;
            await options.save(snapshot);
            await options.saved();
            return true;
        } finally {
            saving = false;
        }
    };
}
