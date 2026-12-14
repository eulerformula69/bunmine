import { getJapaneseAnalysisSync, type JapaneseAnalysis } from "../japanese/backend-analysis.js";
import { japaneseTokenizerInstanceState, tokenizeJapaneseTextSync } from "../japanese/japanese-tokenizer.js";
import { fallbackUnits } from "../japanese/lexical-unit.js";
import { buildLexicalHighlightSpans, isDiscourseEnding, resolveOverlappingAnkiMatches } from "./anki-match-model.js";
import { ankiRuntimeWordStatusMap, normalizeHighlightWord, type AnkiTextMatch } from "./word-status-store.js";

interface LexicalMatch extends AnkiTextMatch {
    key: string;
    kind: "exact" | "lemma" | "normalized" | "phrase";
    coversLexicalUnits: boolean;
}

const MATCHABLE = new Set(["lexical", "interjection", "auxiliary", "uncertain", "nominal_function"]);

let lastFallback: { text: string; tokenizer: typeof japaneseTokenizerInstanceState.value; analysis: JapaneseAnalysis } | undefined;

export function getLexicalAnalysis(text: string): JapaneseAnalysis | undefined {
    const backend = getJapaneseAnalysisSync(text);
    if (backend?.tokens.length) return backend;
    const tokenizer = japaneseTokenizerInstanceState.value;
    if (lastFallback?.text === text && lastFallback.tokenizer === tokenizer) return lastFallback.analysis;
    const tokens = tokenizeJapaneseTextSync(text);
    if (!tokens?.length) return undefined;
    const units = fallbackUnits(tokens);
    const analysis = { tokens: units, spans: buildLexicalHighlightSpans(units) };
    lastFallback = { text, tokenizer, analysis };
    return analysis;
}

export function resolveLexicalMatches(text: string, analysis: JapaneseAnalysis, forComprehension = false): LexicalMatch[] {
    if (!ankiRuntimeWordStatusMap.size) return [];
    const indices = new Map(analysis.tokens.map((unit, index) => [unit.start, index]));
    const ends = new Map(analysis.tokens.map((unit, index) => [unit.end, index]));
    const matches: LexicalMatch[] = [];

    for (const { start, end, candidates } of analysis.spans) {
        const first = indices.get(start);
        const last = ends.get(end);
        if (first === undefined || last === undefined || first > last) continue;
        if (!candidates.some((key) => ankiRuntimeWordStatusMap.has(key))) continue;
        const head = analysis.tokens[first];
        if (head.role && !MATCHABLE.has(head.role)) continue;

        const units = analysis.tokens.slice(first, last + 1);
        if (units.some((unit, index) => unit.role === "nonlexical"
            || (index > 0 && units[index - 1].end !== unit.start))) continue;

        const surface = normalizeHighlightWord(text.slice(start, end));
        const lemma = normalizeHighlightWord(head.lemma);
        const lexicalCount = units.filter((unit) => unit.content).length;
        const phraseHead = units.slice(1).reverse().find((unit) => unit.content);
        const phraseLemma = phraseHead && normalizeHighlightWord(text.slice(start, phraseHead.start) + phraseHead.lemma);
        const tail = units[units.length - 1];
        for (const key of candidates) {
            if (tail.role === "particle" && !isDiscourseEnding(head, tail)
                && !(head.pos?.[0] === "動詞" && (key === lemma || key === surface))) continue;
            const status = ankiRuntimeWordStatusMap.get(key)?.status;
            if (!status || status === "unknown") continue;
            const kind = first !== last && key !== lemma && key !== normalizeHighlightWord(head.normalized)
                && key !== normalizeHighlightWord(head.variant)
                ? "phrase" : key === surface ? "exact" : key === lemma ? "lemma" : "normalized";
            if (kind === "phrase" && head.role === "auxiliary" && lexicalCount > 0) continue;
            const establishedPhrase = kind === "phrase" && (key === surface || key === phraseLemma);
            const coversLexicalUnits = head.content && (lexicalCount === 1 || establishedPhrase);
            if (forComprehension && !coversLexicalUnits) continue;
            const priority = establishedPhrase ? (key === surface ? 4 : 3)
                : head.content ? (kind === "exact" || kind === "lemma" ? 2 : 1) : 0;
            matches.push({ start, end, status, key, kind, coversLexicalUnits, priority });
            break;
        }
    }

    return resolveOverlappingAnkiMatches(matches);
}
