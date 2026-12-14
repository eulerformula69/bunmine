import { getJapaneseAnalysisSync, type JapaneseAnalysis } from "../japanese/backend-analysis.js";
import { japaneseTokenizerInstanceState, tokenizeJapaneseTextSync } from "../japanese/japanese-tokenizer.js";
import { fallbackUnits, isCompleteLexicalAnalysis } from "../japanese/lexical-unit.js";
import { buildLexicalHighlightSpans, resolveOverlappingAnkiMatches, type CandidateSpan, type FormKind } from "./anki-match-model.js";
import { ankiRuntimeWordStatusMap, type AnkiTextMatch } from "./word-status-store.js";

export interface LexicalMatch extends AnkiTextMatch {
    key: string;
    kind: FormKind;
    basis: CandidateSpan["basis"];
    first: number;
    last: number;
    coveredUnitIndices: readonly number[];
}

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

const FORM_RANK = { exact: 4, lemma: 3, normalized: 2, variant: 1 };

export function findLexicalMatches(analysis: JapaneseAnalysis): LexicalMatch[] {
    if (!ankiRuntimeWordStatusMap.size) return [];
    const matches: LexicalMatch[] = [];
    for (const span of analysis.spans) {
        for (const { key, kind } of span.forms) {
            const status = ankiRuntimeWordStatusMap.get(key)?.status;
            if (!status || status === "unknown") continue;
            const weakExpression = span.basis === "case-expression" && (kind === "normalized" || kind === "variant");
            matches.push({ start: span.start, end: span.end, first: span.first, last: span.last,
                basis: span.basis, status, key, kind, coveredUnitIndices: weakExpression ? [] : span.coveredUnitIndices });
        }
    }
    return matches;
}

function compareKeys(a: string, b: string): number {
    return a < b ? -1 : Number(a > b);
}

function evidence(match: LexicalMatch): number {
    if (match.basis === "case-expression" || match.basis === "compound" || match.basis === "verbal-noun") {
        return match.kind === "exact" || match.kind === "lemma" ? 3 : 1;
    }
    if (match.basis === "discourse") return 3;
    return match.coveredUnitIndices.length ? 2 : 0;
}

function compareEvidence(a: LexicalMatch, b: LexicalMatch): number {
    return evidence(b) - evidence(a)
        || FORM_RANK[b.kind] - FORM_RANK[a.kind]
        || a.start - b.start
        || b.coveredUnitIndices.length - a.coveredUnitIndices.length
        || compareKeys(a.key, b.key)
        || Number(b.basis === "conjugation") - Number(a.basis === "conjugation")
        || a.end - b.end
        || compareKeys(a.basis, b.basis);
}

export function selectLexicalHighlights(matches: LexicalMatch[]): LexicalMatch[] {
    return resolveOverlappingAnkiMatches(matches, compareEvidence);
}

export function selectLexicalCoverage(matches: LexicalMatch[]): LexicalMatch[] {
    const byUnits = new Map<string, LexicalMatch>();
    for (const match of matches) {
        if (!match.coveredUnitIndices.length) continue;
        const key = match.coveredUnitIndices.join(",");
        const previous = byUnits.get(key);
        if (!previous || compareEvidence(match, previous) < 0) byUnits.set(key, match);
    }
    return [...byUnits.values()];
}
