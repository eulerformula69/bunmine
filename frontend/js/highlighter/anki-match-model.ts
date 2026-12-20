import { isKanjiContainingToken } from "../subtitles/comprehension-level.js";
import type { LexicalUnit } from "../japanese/lexical-unit.js";
import { AnkiRuntimeWordInfo, AnkiTextMatch, AnkiWordStatus, ankiRuntimeWordStatusMap, normalizeHighlightWord, pickBetterStatus } from "./word-status-store.js";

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
    equivalentKeys?: string[];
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
        const equivalents = unit.equivalents ?? [];
        const existing = new Set(wordForms.map(({ key }) => key));
        wordForms.push(...equivalents.filter(key => !existing.has(key)).map(key => ({ key, kind: "variant" as const })));
        add(index, index, "word", wordForms);
        if (equivalents.length && wordForms.length) spans[spans.length - 1].equivalentKeys = equivalents;

        const end = chainEnds[index];
        if (end > index) {
            const full = units.slice(index, end + 1).map((part) => part.surface).join("");
            add(index, end, "conjugation", [...wordForms, ...forms(full)]);
            if (equivalents.length) spans[spans.length - 1].equivalentKeys = equivalents;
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

export interface LexicalMatch extends AnkiTextMatch {
    key: string;
    kind: FormKind;
    basis: CandidateSpan["basis"];
    first: number;
    last: number;
    coveredUnitIndices: readonly number[];
}

const FORM_RANK = { exact: 4, lemma: 3, normalized: 2, variant: 1 };

const runtimeMatches = new WeakMap<CandidateSpan[], { revision: number; matches: LexicalMatch[] }>();

export function findLexicalMatches(analysis: { spans: CandidateSpan[]; tokens?: LexicalUnit[] },
    wordStatuses: ReadonlyMap<string, AnkiRuntimeWordInfo> = ankiRuntimeWordStatusMap): LexicalMatch[] {
    const cached = runtimeMatches.get(analysis.spans);
    if (wordStatuses === ankiRuntimeWordStatusMap && cached?.revision === ankiRuntimeWordStatusMap.revision) {
        return cached.matches;
    }
    if (!wordStatuses.size) return [];
    const matches: LexicalMatch[] = [];
    for (const span of analysis.spans) {
        let equivalent: LexicalMatch | undefined;
        for (const { key, kind } of span.forms) {
            const info = wordStatuses.get(key);
            const unit = analysis.tokens?.[span.first];
            const isEquivalent = span.equivalentKeys?.includes(key);
            const reading = isEquivalent && unit?.equivalentReading ? unit.equivalentReading
                : unit?.surface === unit?.lemma || unit?.pos?.[0] === "名詞" ? unit?.reading : undefined;
            const byReading = info?.source !== "known-basic" && info?.readingStatuses
                && (span.basis === "word" || isEquivalent) && reading;
            const status = byReading ? info.readingStatuses?.[normalizeHighlightWord(reading)] : info?.status;
            if (!status || status === "unknown") continue;
            const weakExpression = span.basis === "case-expression" && (kind === "normalized" || kind === "variant");
            const match = { start: span.start, end: span.end, first: span.first, last: span.last,
                basis: span.basis, status, key, kind, coveredUnitIndices: weakExpression ? [] : span.coveredUnitIndices };
            if (isEquivalent) {
                if (!equivalent || (status !== equivalent.status && pickBetterStatus(equivalent.status, status) === status)
                    || (status === equivalent.status && compareEvidence(match, equivalent) < 0)) equivalent = match;
            } else {
                matches.push(match);
            }
        }
        if (equivalent) matches.push(equivalent);
    }
    if (wordStatuses === ankiRuntimeWordStatusMap) {
        runtimeMatches.set(analysis.spans, { revision: ankiRuntimeWordStatusMap.revision, matches });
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

export function isLearnedAnkiStatusForComprehension(status: AnkiWordStatus | undefined): boolean {
    return status === "young" || status === "mature";
}

export interface UnknownCountOptions {
    includeKanaWords?: boolean;
}

const KANA_ONLY = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
export function learnedIndices(matches: LexicalMatch[]): Set<number> {
    const indices = new Set<number>();
    for (const match of selectLexicalCoverage(matches)) {
        if (!isLearnedAnkiStatusForComprehension(match.status)) continue;
        for (const index of match.coveredUnitIndices) indices.add(index);
    }
    return indices;
}

// A leading parenthesized speaker label is metadata, not spoken vocabulary.
export function speakerSpans(text: string): { start: number; end: number }[] {
    return Array.from(text.matchAll(/^[\t \u3000]*[〈《＜<「『【]*[\t \u3000]*[（(]([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー・々]{1,16})[）)](?=[\t \u3000]*\S)/gmu), match => ({
        start: match.index!, end: match.index! + match[0].length
    }));
}

let seriesNames = new Set<string>();
export function setSeriesNames(names: string[]): void {
    seriesNames = new Set(names.map(normalizeHighlightWord));
}

export function seriesNameIndices(units: LexicalUnit[]): Set<number> {
    const indices = new Set<number>();
    if (!seriesNames.size) return indices;
    const maxLength = Math.max(...Array.from(seriesNames, name => name.length));
    for (let start = 0; start < units.length; start++) {
        let surface = "";
        for (let end = start; end < units.length; end++) {
            if (end > start && units[end - 1].end !== units[end].start) break;
            surface += units[end].surface;
            const key = normalizeHighlightWord(surface);
            if (key.length > maxLength) break;
            if (seriesNames.has(key)) for (let i = start; i <= end; i++) indices.add(i);
        }
    }
    return indices;
}

export function isPersonName(unit: LexicalUnit): boolean {
    return !!unit.pos?.includes("固有名詞") || seriesNames.has(normalizeHighlightWord(unit.surface))
        || seriesNames.has(normalizeHighlightWord(unit.lemma));
}

export function countReason(unit: LexicalUnit, learned: boolean, includeKanaWords: boolean, speakers: { start: number; end: number }[]): string {
    if (speakers.some(span => unit.start >= span.start && unit.end <= span.end)) return "speaker";
    if (isPersonName(unit)) return "person_name";
    if (unit.role !== "lexical") return unit.role;
    if (!isKanjiContainingToken(unit.surface)) {
        if (!KANA_ONLY.test(unit.surface.normalize("NFKC"))) return "outside-japanese-word-policy";
        if (!includeKanaWords) return "kana-disabled";
    }
    return learned ? "learned" : "unknown";
}
