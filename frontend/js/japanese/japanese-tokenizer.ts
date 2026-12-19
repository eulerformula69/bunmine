import { type JapaneseAnalysis, getJapaneseAnalysisSync, prefetchJapaneseAnalysis } from "./backend-analysis.js";
import type { JapaneseToken } from "../types/runtime-types.js";

const adapted = new WeakMap<JapaneseAnalysis, JapaneseToken[]>();

export function tokenizeJapaneseTextSync(text: string): JapaneseToken[] | null {
    const analysis = getJapaneseAnalysisSync(text);
    if (!analysis?.complete) return null;
    const cached = adapted.get(analysis);
    if (cached) return cached;
    const tokens = analysis.tokens.map(({ surface, lemma, reading, start, end, pos }) => ({
        surface_form: surface, basic_form: lemma, reading, start, end,
        word_position: start + 1, pos: pos?.[0]
    }));
    adapted.set(analysis, tokens);
    return tokens;
}

export async function tokenizeJapaneseText(text: string): Promise<JapaneseToken[]> {
    await prefetchJapaneseAnalysis([text]);
    const tokens = tokenizeJapaneseTextSync(text);
    if (!tokens) throw new Error("Incomplete Sudachi analysis");
    return tokens;
}
