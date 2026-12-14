import type { LexicalUnit } from "../japanese/lexical-unit.js";
import { AnkiTextMatch, normalizeHighlightWord } from "./word-status-store.js";

export type FormKind = "exact" | "lemma" | "normalized" | "variant";
export type MatchBasis = "word" | "conjugation" | "compound" | "verbal-noun" | "case-expression" | "discourse";
export interface CandidateForm { key: string; kind: FormKind }
export interface CandidateSpan {
    start: number;
    end: number;
    first: number;
    last: number;
    forms: CandidateForm[];
    basis: MatchBasis;
    coveredUnitIndices: number[];
}

const CHAIN_PARTICLES = new Set(["て", "で", "たら", "ても", "でも", "ば"]);
const EXPRESSION_CASES = new Set(["を", "に", "と", "で"]);
const MAX_PHRASE_TOKENS = 8;

function forms(exact?: string, lemma?: string, normalized?: string, variant?: string): CandidateForm[] {
    const values: [FormKind, string | undefined][] = [
        ["exact", exact], ["lemma", lemma], ["normalized", normalized], ["variant", variant]
    ];
    return values.flatMap(([kind, value]) => {
        const key = normalizeHighlightWord(value);
        return key && key !== "*" ? [{ key, kind }] : [];
    });
}

function isPredicate(unit: LexicalUnit): boolean {
    return unit.pos?.[0] === "動詞" || unit.pos?.[0] === "形容詞";
}

function isChainTail(unit: LexicalUnit): boolean {
    return unit.role === "auxiliary"
        || (unit.role === "particle" && CHAIN_PARTICLES.has(unit.surface))
        || (unit.role === "suffix" && (unit.pos?.[0] === "動詞" || unit.pos?.[1] === "動詞的"));
}

function chainEnd(units: LexicalUnit[], start: number): number {
    let end = start;
    while (end + 1 < units.length && units[end].end === units[end + 1].start && isChainTail(units[end + 1])) {
        end += 1;
    }
    return end;
}

function isNominal(unit: LexicalUnit): boolean {
    return unit.pos?.[0] === "名詞" || unit.role === "suffix" || unit.pos?.[0] === "接頭辞"
        || unit.pos?.[0] === "接頭詞";
}

function expressionBasis(units: LexicalUnit[], first: number, last: number): MatchBasis | undefined {
    const head = units[first];
    const tail = units[last];
    const prefix = units.slice(first, last);
    if (tail.role === "particle") {
        const atBoundary = !units[last + 1] || units[last + 1].role === "nonlexical"
            || tail.end !== units[last + 1].start;
        if (last === first + 1 && atBoundary && (head.role === "interjection" || head.pos?.[0] === "副詞")
            && (tail.pos?.[1]?.includes("終助詞") || tail.surface === "か")) return "discourse";
        return;
    }
    if (prefix.every(isNominal) && (isNominal(tail)
        || (tail.pos?.[0] === "動詞" && tail.conjugation?.startsWith("連用形") && last - first >= 2))) return "compound";
    if (tail.role === "auxiliary" && tail.lemma === "する" && prefix.every(isNominal)) return "verbal-noun";
    const marker = units[last - 1];
    if (last - first >= 2 && tail.role === "lexical" && isPredicate(tail)
        && marker.role === "particle" && marker.pos?.[1] === "格助詞" && EXPRESSION_CASES.has(marker.surface)
        && units.slice(first, last - 1).every(isNominal)) return "case-expression";
}

export function buildLexicalHighlightSpans(units: LexicalUnit[]): CandidateSpan[] {
    const spans: CandidateSpan[] = [];
    const chainEnds = units.map((unit, index) => isPredicate(unit) ? chainEnd(units, index) : index);

    function add(first: number, last: number, basis: MatchBasis, candidates: CandidateForm[], through = first) {
        if (!candidates.length) return;
        const coveredUnitIndices: number[] = [];
        for (let index = first; index <= through; index += 1) {
            if (units[index].role === "lexical") coveredUnitIndices.push(index);
        }
        spans.push({ first, last, start: units[first].start, end: units[last].end,
            basis, forms: candidates, coveredUnitIndices });
    }

    for (const [index, unit] of units.entries()) {
        if (unit.role === "particle" || unit.role === "nonlexical" || unit.role === "suffix") continue;
        const { surface, lemma, normalized, variant } = unit;
        const wordForms = forms(surface, lemma, normalized, variant);
        add(index, index, "word", wordForms);

        const end = chainEnds[index];
        if (end > index) {
            const full = units.slice(index, end + 1).map((part) => part.surface).join("");
            add(index, end, "conjugation", [...wordForms, ...forms(full)]);
        }
    }

    for (let first = 0; first < units.length; first += 1) {
        const head = units[first];
        if (!isNominal(head) && head.role !== "interjection" && head.pos?.[0] !== "副詞") continue;

        let prefix = head.surface;
        for (let last = first + 1; last < Math.min(units.length, first + MAX_PHRASE_TOKENS); last += 1) {
            const unit = units[last];
            if (unit.role === "nonlexical" || unit.role === "grammar" || units[last - 1].end !== unit.start) break;
            const basis = expressionBasis(units, first, last);
            if (basis) {
                if (basis !== "case-expression" || unit.surface === unit.lemma) {
                    add(first, last, basis, forms(prefix + unit.surface), last);
                }
                if (basis === "case-expression" || basis === "verbal-noun") {
                    add(first, chainEnds[last], basis, forms(undefined, unit.lemma && prefix + unit.lemma,
                        unit.normalized && prefix + unit.normalized, unit.variant && prefix + unit.variant), last);
                }
            }

            if (unit.role === "particle" && (unit.pos?.[1] !== "格助詞" || !EXPRESSION_CASES.has(unit.surface))) break;
            if (unit.role !== "particle" && !isNominal(unit)) break;
            prefix += unit.surface;
        }
    }

    return spans;
}

export function resolveOverlappingAnkiMatches<T extends AnkiTextMatch>(
    matches: T[], compare?: (left: T, right: T) => number
): T[] {
    const selected: T[] = [];
    for (const match of matches.filter(({ start, end }) => end > start).sort(compare ?? ((a, b) =>
        (b.end - b.start) - (a.end - a.start) || a.start - b.start))) {
        if (!selected.some((other) => match.start < other.end && match.end > other.start)) selected.push(match);
    }
    return selected.sort((a, b) => a.start - b.start);
}
