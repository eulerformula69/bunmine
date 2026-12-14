import type { LexicalUnit } from "../japanese/lexical-unit.js";
import { AnkiTextMatch, HighlightSpan, normalizeHighlightWord } from "./word-status-store.js";

const CHAIN_PARTICLES = new Set(["て", "で", "たら", "ても", "でも", "ば"]);
const MAX_PHRASE_TOKENS = 8;

function candidatesFor(...values: unknown[]): string[] {
    return [...new Set(values.map(normalizeHighlightWord).filter((value) => value && value !== "*"))];
}

function isChainTail(unit: LexicalUnit): boolean {
    return unit.role === "auxiliary"
        || (unit.role === "particle" && CHAIN_PARTICLES.has(unit.surface))
        || (unit.role === "suffix" && (unit.pos?.[0] === "動詞" || unit.pos?.[1] === "動詞的"));
}

export function isDiscourseEnding(head: LexicalUnit, tail: LexicalUnit): boolean {
    return tail.role === "particle" && tail.pos?.[1] === "終助詞"
        && (head.role === "interjection" || head.pos?.[0] === "副詞");
}

function chainEnd(units: LexicalUnit[], start: number): number {
    let end = start;
    while (end + 1 < units.length && units[end].end === units[end + 1].start && isChainTail(units[end + 1])) {
        end += 1;
    }
    return end;
}

function makeSpan(units: LexicalUnit[], start: number, end: number, candidates: string[]): HighlightSpan {
    return {
        start: units[start].start,
        end: units[end].end,
        surface: units.slice(start, end + 1).map((unit) => unit.surface).join(""),
        candidates
    };
}

export function buildLexicalHighlightSpans(units: LexicalUnit[]): HighlightSpan[] {
    const spans: HighlightSpan[] = [];
    const chainEnds = units.map((unit, index) => unit.pos?.[0] === "動詞" ? chainEnd(units, index) : index);

    for (const [index, unit] of units.entries()) {
        if (unit.role === "particle" || unit.role === "nonlexical" || unit.role === "suffix") continue;
        const { surface, lemma, normalized, variant } = unit;
        spans.push(makeSpan(units, index, index, candidatesFor(surface, lemma, normalized, variant)));

        const end = chainEnds[index];
        if (end > index) {
            const span = makeSpan(units, index, end, []);
            span.candidates = candidatesFor(surface, lemma, span.surface, normalized, variant);
            spans.push(span);
        }
    }

    for (let start = 0; start < units.length; start += 1) {
        const head = units[start];
        if (head.role === "particle" || head.role === "nonlexical" || head.role === "suffix") continue;

        let prefix = head.surface;
        for (let end = start + 1; end < Math.min(units.length, start + MAX_PHRASE_TOKENS); end += 1) {
            const unit = units[end];
            if (unit.role === "nonlexical" || units[end - 1].end !== unit.start) break;

            if (unit.role !== "particle" || isDiscourseEnding(head, unit)) {
                const exact = candidatesFor(prefix + unit.surface);
                const inflected = unit.pos?.[0] === "動詞" || unit.pos?.[0] === "形容詞"
                    ? candidatesFor(unit.lemma && prefix + unit.lemma, unit.normalized && prefix + unit.normalized)
                    : [];
                if (chainEnds[end] > end && inflected.length) {
                    spans.push(makeSpan(units, start, chainEnds[end], inflected));
                } else {
                    exact.push(...inflected);
                }
                spans.push(makeSpan(units, start, end, [...new Set(exact)]));
            }

            prefix += unit.surface;
        }
    }

    return spans;
}

export function resolveOverlappingAnkiMatches<T extends AnkiTextMatch>(matches: T[]): T[] {
    const selected: T[] = [];

    for (const match of matches
        .filter((item) => item.end > item.start)
        .sort((a, b) => {
            const priority = (b.priority ?? 0) - (a.priority ?? 0);
            if (priority) return priority;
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
