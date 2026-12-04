import { AnkiTextMatch,HighlightSpan,normalizeHighlightWord } from "./word-status-store.js";

import { JapaneseToken } from "../types/runtime-types.js";

const CHAIN_PARTICLES = new Set(["て", "で", "たら", "ても", "でも", "ば"]);
const CHAIN_TAIL_VERBS = new Set(["しまう", "ちゃう", "いる", "ある", "くれる", "もらう", "くださる"]);
const MAX_PHRASE_TOKENS = 8;

function candidatesFor(...values: unknown[]): string[] {
    return [...new Set(values.map(normalizeHighlightWord).filter((value) => value && value !== "*"))];
}

export function getTokenStart(token: JapaneseToken): number {
    return token.start ?? Math.max(0, Number(token.word_position || 1) - 1);
}

export function getTokenEnd(token: JapaneseToken): number {
    return token.end ?? getTokenStart(token) + (token.surface_form || "").length;
}

export function getJapaneseTokenCandidates(token: JapaneseToken): string[] {
    return candidatesFor(token.surface_form, token.basic_form);
}

export function isVerbChainTailToken(token: JapaneseToken): boolean {
    return token.pos === "助動詞"
        || (token.pos === "助詞" && CHAIN_PARTICLES.has(token.surface_form || ""))
        || (token.pos === "動詞" && (CHAIN_TAIL_VERBS.has(token.basic_form || "") || token.pos_detail_1 === "接尾"));
}

function getVerbChainEndIndex(tokens: JapaneseToken[], index: number): number {
    let end = index;
    while (end + 1 < tokens.length
        && getTokenEnd(tokens[end]) === getTokenStart(tokens[end + 1])
        && isVerbChainTailToken(tokens[end + 1])) {
        end += 1;
    }
    return end;
}

function makeSpan(tokens: JapaneseToken[], start: number, end: number, candidates: string[]): HighlightSpan {
    return {
        start: getTokenStart(tokens[start]),
        end: getTokenEnd(tokens[end]),
        surface: tokens.slice(start, end + 1).map((token) => token.surface_form || "").join(""),
        candidates
    };
}

export function buildJapaneseHighlightSpans(tokens: JapaneseToken[]): HighlightSpan[] {
    const spans: HighlightSpan[] = [];

    for (const [index, token] of tokens.entries()) {
        const surface = token.surface_form || "";
        if (token.pos !== "助詞" || surface.length > 1) {
            spans.push(makeSpan(tokens, index, index, getJapaneseTokenCandidates(token)));
        }

        if (token.pos !== "動詞") continue;
        const end = getVerbChainEndIndex(tokens, index);
        if (end > index) {
            const span = makeSpan(tokens, index, end, []);
            span.candidates = candidatesFor(token.surface_form, token.basic_form, span.surface);
            spans.push(span);
        }
    }

    return spans.concat(buildJapanesePhraseSpans(tokens));
}

export function buildJapanesePhraseSpans(tokens: JapaneseToken[]): HighlightSpan[] {
    const spans: HighlightSpan[] = [];

    for (let start = 0; start < tokens.length; start += 1) {
        let prefix = "";
        for (let end = start; end < Math.min(tokens.length, start + MAX_PHRASE_TOKENS); end += 1) {
            const token = tokens[end];
            const surface = token.surface_form || "";
            if (!surface.trim() || (end > start && getTokenEnd(tokens[end - 1]) !== getTokenStart(token))) break;

            if (end > start) {
                const exact = candidatesFor(prefix + surface);
                const basic = token.basic_form;
                const inflected = basic && basic !== "*" && (token.pos === "動詞" || token.pos === "形容詞");
                const chainEnd = token.pos === "動詞" ? getVerbChainEndIndex(tokens, end) : end;

                if (inflected && chainEnd === end) exact.push(...candidatesFor(prefix + basic));
                spans.push(makeSpan(tokens, start, end, [...new Set(exact)]));
                if (inflected && chainEnd > end) {
                    spans.push(makeSpan(tokens, start, chainEnd, candidatesFor(prefix + basic)));
                }
            }
            prefix += surface;
        }
    }
    return spans;
}

export const buildJapaneseCompoundSpans = buildJapanesePhraseSpans;

export function resolveOverlappingAnkiMatches(matches: AnkiTextMatch[]): AnkiTextMatch[] {
    const selected: AnkiTextMatch[] = [];

    for (const match of matches
        .filter((item) => item.end > item.start)
        .sort((a, b) => {
            const lengthDiff = (b.end - b.start) - (a.end - a.start);
            if (lengthDiff !== 0) return lengthDiff;
            return a.start - b.start;
        })) {
        const overlaps = selected.some((prev) =>
            match.start < prev.end &&
            match.end > prev.start
        );

        if (!overlaps) {
            selected.push(match);
        }
    }

    return selected.sort((a, b) => {
        if (a.start !== b.start) return a.start - b.start;
        return (b.end - b.start) - (a.end - a.start);
    });
}
