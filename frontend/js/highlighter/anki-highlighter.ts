import { logger } from "../core/logger.js";
import { findLexicalMatches, getLexicalAnalysis, selectLexicalHighlights, selectLexicalCoverage } from "./lexical-matches.js";

import { AnkiTextMatch,ankiRuntimeWordStatusMap,katakanaToHiragana,normalizeHighlightWord } from "./word-status-store.js";

import { resolveOverlappingAnkiMatches, learnedIndices, speakerSpans, isPersonName, countReason, type UnknownCountOptions } from "./anki-match-model.js";


import { loadHighlightWordIndexes } from "./word-index-sync.js";

import { overlay } from "../core/dom.js";

import { renderSubtitleOverlay } from "../subtitles/subtitles.js";

import { getActiveSubtitleEntries,getActiveSubtitles } from "../subtitles/timing.js";

export { isLearnedAnkiStatusForComprehension, type UnknownCountOptions } from "./anki-match-model.js";

import { getSubtitleHighlightSettings } from "./subtitles-highlighter.js";

export function findKnownRawMatchesInText(text: string): AnkiTextMatch[] {
    const source = String(text || "");
    if (!source) return [];
    const haystack = katakanaToHiragana(source);
    const matches: AnkiTextMatch[] = [];

    for (const [word, { status }] of ankiRuntimeWordStatusMap) {
        if (!word || !status || status === "unknown") continue;

        for (let start = haystack.indexOf(word); start >= 0; start = haystack.indexOf(word, start + 1)) {
            const end = start + word.length;
            if (!/[\p{L}\p{N}\p{M}]$/u.test(source.slice(0, start))
                && !/^[\p{L}\p{N}\p{M}]/u.test(source.slice(end))) {
                matches.push({ start, end, status });
            }
        }
    }

    return matches;
}

export function collectSubtitleCandidates(text: string): string[] {
    const spans = getLexicalAnalysis(text)?.spans ?? [];
    return [...new Set(spans.flatMap((span) => span.forms.map(({ key }) => key)))];
}

export async function ensureStatusesForSubtitleText(text: string, { rerender = true, silent = false } = {}) {
    await loadHighlightWordIndexes();

    if (!silent) {
        const candidates = collectSubtitleCandidates(text);
        const knownCount = candidates.filter((candidate) => ankiRuntimeWordStatusMap.has(candidate)).length;
        logger.info(`Snapshot highlighter matched ${knownCount}/${candidates.length} subtitle candidates`);
    }

    if (rerender) {
        rerenderCurrentSubtitleWithAnkiHighlighter();
    }
}

export async function ensureStatusesForCandidates(candidates: string[], { silent = false } = {}) {
    await loadHighlightWordIndexes();

    if (!silent) {
        const uniqueCandidates = [...new Set(candidates)].filter(Boolean);
        const knownCount = uniqueCandidates.filter((candidate) => ankiRuntimeWordStatusMap.has(candidate)).length;
        logger.info(`Snapshot batch matched ${knownCount}/${uniqueCandidates.length} candidates`);
    }
}

export function rerenderCurrentSubtitleWithAnkiHighlighter() {
    if (typeof overlay === "undefined") return;

    renderSubtitleOverlay({
        overlay,
        cues: getActiveSubtitles(),
        cueIndices: getActiveSubtitleEntries().map(({ index }) => index),
        highlighter: ankiSubtitleHighlighter
    });
}

export function findAnkiMatchesInText(text: string): AnkiTextMatch[] {
    const analysis = getLexicalAnalysis(text);
    return analysis
        ? selectLexicalHighlights(findLexicalMatches(analysis))
        : resolveOverlappingAnkiMatches(findKnownRawMatchesInText(text));
}

export function getUnknownKanjiTokenCountForText(
    text: string, { includeKanaWords = false }: UnknownCountOptions = {}
): number | null {
    const analysis = getLexicalAnalysis(text);
    if (!analysis?.complete) return null;

    const learned = learnedIndices(findLexicalMatches(analysis));
    const speakers = speakerSpans(text);
    return analysis.tokens.reduce((count, unit, index) =>
        count + Number(countReason(unit, learned.has(index), includeKanaWords, speakers) === "unknown"), 0);
}

export function diagnoseSubtitleVocabulary(text: string, { includeKanaWords = false }: UnknownCountOptions = {}) {
    const analysis = getLexicalAnalysis(text);
    if (!analysis) return { state: "unavailable", unknownCount: null } as const;

    const matches = findLexicalMatches(analysis);
    const learned = learnedIndices(matches);
    const speakers = speakerSpans(text);
    const units = analysis.tokens.map((unit, index) => ({
        ...unit, index, countReason: countReason(unit, learned.has(index), includeKanaWords, speakers)
    }));
    const unknownUnits = units.filter((unit) => unit.countReason === "unknown");
    const uncertain = !analysis.complete;
    return {
        state: uncertain ? "uncertain" : "complete", source: analysis.source,
        units, matches, coverage: selectLexicalCoverage(matches), highlights: selectLexicalHighlights(matches), unknownUnits,
        unknownCount: uncertain ? null : unknownUnits.length
    } as const;
}

export const ankiSubtitleHighlighter = {
    diagnoseVocabulary(text: string) {
        const input = document.getElementById("subtitleComprehensionCountKana") as HTMLInputElement | null;
        return diagnoseSubtitleVocabulary(text, { includeKanaWords: input?.checked });
    },
    canAnalyze(text: string) {
        return Boolean(getLexicalAnalysis(text));
    },

    get enabled() {
        return getSubtitleHighlightSettings().enabled;
    },

    get statusSettings() {
        return getSubtitleHighlightSettings().statusSettings;
    },

    getStatusForTextToken(token: string) {
        const clean = String(token || "")
            .trim()
            .replace(/[.,!?;:()[\]'"「」『』。、！？]/g, "");

        return ankiRuntimeWordStatusMap.get(normalizeHighlightWord(clean))?.status || "unknown";
    },

    findParticleSpans(text: string) {
        const speakers = speakerSpans(text);
        const units = (getLexicalAnalysis(text)?.tokens ?? []).filter(unit =>
            unit.role === "particle" || unit.role === "auxiliary" || isPersonName(unit)
            || unit.role === "nonlexical" && !/[\p{L}\p{N}]/u.test(unit.surface));
        return [...speakers, ...units.filter(unit => !speakers.some(span => unit.start < span.end && unit.end > span.start))]
            .sort((a, b) => a.start - b.start);
    },

    findMatchesInText(text: string) {
        return findAnkiMatchesInText(text);
    },

    getUnknownKanjiTokenCount(text: string) {
        const input = document.getElementById("subtitleComprehensionCountKana") as HTMLInputElement | null;
        return getUnknownKanjiTokenCountForText(text, { includeKanaWords: input?.checked });
    }
};
