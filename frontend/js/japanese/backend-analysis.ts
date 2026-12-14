import { buildLexicalHighlightSpans } from "../highlighter/anki-match-model.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";
import { HighlightSpan } from "../highlighter/word-status-store.js";

import type { LexicalUnit } from "./lexical-unit.js";

export interface JapaneseAnalysis {
    tokens: LexicalUnit[];
    spans: Array<Pick<HighlightSpan, "start" | "end" | "candidates">>;
}

const MAX_CACHED_TEXTS = 6000;
const cache = new Map<string, JapaneseAnalysis>();

export function getJapaneseAnalysisSync(text: string): JapaneseAnalysis | undefined {
    return cache.get(text);
}

export async function prefetchJapaneseAnalysis(texts: string[], isCurrent = () => true): Promise<void> {
    const unique = [...new Set(texts.filter((text) => text && text.length <= 2000))];

    for (let index = 0; index < unique.length && isCurrent(); index += 200) {
        const missing = unique.slice(index, index + 200).filter((text) => !cache.has(text));
        if (!missing.length) continue;

        const { response, data } = await apiJson<{ items?: Array<Omit<JapaneseAnalysis, "spans"> & { text: string; spans?: JapaneseAnalysis["spans"] }> }>("/japanese/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ texts: missing, morphologyOnly: true })
        });
        if (!response.ok || !data.items) {
            throw new Error(getApiErrorMessage(data, "Japanese analysis failed"));
        }

        for (const { text, tokens, spans } of data.items) {
            cache.set(text, { tokens, spans: spans ?? buildLexicalHighlightSpans(tokens) });
        }
        while (cache.size > MAX_CACHED_TEXTS) {
            const oldest = cache.keys().next();
            if (oldest.done) break;
            cache.delete(oldest.value);
        }
    }
}
