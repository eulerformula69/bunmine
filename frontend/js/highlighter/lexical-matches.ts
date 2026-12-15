import { getJapaneseAnalysisSync, type JapaneseAnalysis } from "../japanese/backend-analysis.js";
import { japaneseTokenizerInstanceState, tokenizeJapaneseTextSync } from "../japanese/japanese-tokenizer.js";
import { fallbackUnits, isCompleteLexicalAnalysis } from "../japanese/lexical-unit.js";
import { buildLexicalHighlightSpans } from "./anki-match-model.js";
export { findLexicalMatches, selectLexicalHighlights, selectLexicalCoverage, type LexicalMatch } from "./anki-match-model.js";

let lastFallback: { text: string; tokenizer: typeof japaneseTokenizerInstanceState.value; analysis: JapaneseAnalysis } | undefined;

export function getLexicalAnalysis(text: string): JapaneseAnalysis | undefined {
    const backend = getJapaneseAnalysisSync(text);
    if (backend?.tokens.length) return backend;
    const tokenizer = japaneseTokenizerInstanceState.value;
    if (lastFallback?.text === text && lastFallback.tokenizer === tokenizer) return lastFallback.analysis;
    const tokens = tokenizeJapaneseTextSync(text);
    if (!tokens?.length) return undefined;
    const units = fallbackUnits(tokens);
    const analysis: JapaneseAnalysis = {
        tokens: units, spans: buildLexicalHighlightSpans(units), source: "kuromoji",
        complete: isCompleteLexicalAnalysis(text, units)
    };
    lastFallback = { text, tokenizer, analysis };
    return analysis;
}
