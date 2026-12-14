import { buildLexicalHighlightSpans, type CandidateSpan } from "../highlighter/anki-match-model.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";

import { isCompleteLexicalAnalysis, type LexicalUnit } from "./lexical-unit.js";

export interface JapaneseAnalysis {
    tokens: LexicalUnit[];
    spans: CandidateSpan[];
    source: "sudachi" | "kuromoji";
    complete: boolean;
}

type WireUnit = Omit<LexicalUnit, "role"> & { role?: LexicalUnit["role"]; content?: boolean };
interface WireAnalysis {
    text: string;
    tokens: WireUnit[];
    spans?: Array<{start: number; end: number; candidates: string[]}>;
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

        const { response, data } = await apiJson<{ items?: WireAnalysis[] }>("/japanese/analyze", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ texts: missing, morphologyOnly: true })
        });
        if (!response.ok || !data.items) {
            throw new Error(getApiErrorMessage(data, "Japanese analysis failed"));
        }

        for (const { text, tokens, spans } of data.items) {
            const units = tokens.map(({ role, content, ...token }): LexicalUnit => ({
                ...token, role: role ?? (content ? "lexical" : "uncertain"),
                conjugation: token.conjugation ?? token.pos?.[5]
            }));
            const candidates = buildLexicalHighlightSpans(units);
            // Old responses have precomputed candidates. Only import aliases for a single token.
            if (spans && tokens.some(({ role }) => !role)) {
                for (const candidate of candidates) {
                    if (candidate.first !== candidate.last) continue;
                    const legacy = spans.find(({ start, end }) => start === candidate.start && end === candidate.end);
                    for (const key of legacy?.candidates ?? []) candidate.forms.push({ key, kind: "normalized" });
                }
            }
            cache.set(text, { tokens: units, spans: candidates, source: "sudachi", complete: isCompleteLexicalAnalysis(text, units) });
        }
        while (cache.size > MAX_CACHED_TEXTS) {
            const oldest = cache.keys().next();
            if (oldest.done) break;
            cache.delete(oldest.value);
        }
    }
}
