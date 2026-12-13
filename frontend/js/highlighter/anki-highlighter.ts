import { logger } from "../core/logger.js";
import { JapaneseToken } from "../types/runtime-types.js";

import { AnkiTextMatch,AnkiWordStatus,HighlightSpan,ankiRuntimeWordStatusMap,katakanaToHiragana,normalizeHighlightWord } from "./word-status-store.js";

import { buildJapaneseHighlightSpans,getTokenEnd,getTokenStart,resolveOverlappingAnkiMatches } from "./anki-match-model.js";

import { getJapaneseAnalysisSync } from "../japanese/backend-analysis.js";
import { japaneseTokenizerInstanceState, tokenizeJapaneseTextSync } from "../japanese/japanese-tokenizer.js";

import { loadHighlightWordIndexes } from "./word-index-sync.js";

import { overlay } from "../core/dom.js";

import { renderSubtitleOverlay } from "../subtitles/subtitles.js";

import { getActiveSubtitleEntries,getActiveSubtitles } from "../subtitles/timing.js";

import { isKanjiContainingToken } from "../subtitles/comprehension-level.js";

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
    const analysis = getJapaneseAnalysisSync(text);
    const tokens = analysis ? null : tokenizeJapaneseTextSync(text);
    const spans = analysis?.spans ?? (tokens ? buildJapaneseHighlightSpans(tokens) : []);
    return [...new Set(spans.flatMap((span) => span.candidates))];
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

function matchSpans(spans: ReadonlyArray<Pick<HighlightSpan, "start" | "end" | "candidates">>): AnkiTextMatch[] {
    const matches: AnkiTextMatch[] = [];
    for (const span of spans) {
        for (const candidate of span.candidates) {
            const status = ankiRuntimeWordStatusMap.get(candidate)?.status;
            if (!status || status === "unknown") continue;
            matches.push({ start: span.start, end: span.end, status });
            break;
        }
    }
    return resolveOverlappingAnkiMatches(matches);
}

export function findAnkiMatchesInText(text: string): AnkiTextMatch[] {
    const source = String(text || "");
    const analysis = getJapaneseAnalysisSync(source);
    if (analysis) return matchSpans(analysis.spans);

    const tokens = tokenizeJapaneseTextSync(source);
    return tokens
        ? matchSpans(buildJapaneseHighlightSpans(tokens))
        : resolveOverlappingAnkiMatches(findKnownRawMatchesInText(source));
}

export function isLearnedAnkiStatusForComprehension(status: AnkiWordStatus | undefined): boolean {
    return status === "young" || status === "mature";
}

export interface UnknownCountOptions {
    includeKanaWords?: boolean;
}

const KANA_ONLY = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
const KANA_CONTENT_POS = new Set(["名詞", "動詞", "形容詞", "副詞", "感動詞", "連体詞"]);
const KANA_SKIP_DETAIL = new Set(["非自立", "接尾", "代名詞", "数"]);
const KANA_STOP_LEMMAS = new Set(["する", "いる", "ある", "なる", "できる", "いく", "くる", "こと", "もの", "ん", "よう", "ため", "そう"]);

function isCountableKanaToken(token: JapaneseToken): boolean {
    return KANA_CONTENT_POS.has(token.pos || "")
        && !KANA_SKIP_DETAIL.has(token.pos_detail_1 || "")
        && !KANA_STOP_LEMMAS.has(token.basic_form || token.surface_form || "");
}

export function getUnknownKanjiTokenCountForText(text: string, { includeKanaWords = false }: UnknownCountOptions = {}): number {
    const source = String(text || "");
    const analysis = getJapaneseAnalysisSync(source);
    const fallbackTokens = analysis ? null : tokenizeJapaneseTextSync(source);
    if (!analysis && !fallbackTokens) return 0;

    const tokens = analysis?.tokens ?? (fallbackTokens ?? []).map((token) => ({
        surface: token.surface_form || "",
        start: getTokenStart(token),
        end: getTokenEnd(token),
        content: includeKanaWords && isCountableKanaToken(token)
    }));
    const spans = analysis?.spans ?? buildJapaneseHighlightSpans(fallbackTokens ?? []);
    const learnedMatches = matchSpans(spans).filter((match) => isLearnedAnkiStatusForComprehension(match.status));

    return tokens.filter(({ surface, start, end, content }) =>
        (isKanjiContainingToken(surface) || (includeKanaWords && content && KANA_ONLY.test(surface.normalize("NFKC"))))
        && !learnedMatches.some((match) => match.start <= start && match.end >= end)
    ).length;
}

export const ankiSubtitleHighlighter = {
    canAnalyze(text: string) {
        return Boolean(japaneseTokenizerInstanceState.value || getJapaneseAnalysisSync(text));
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

    findMatchesInText(text: string) {
        return findAnkiMatchesInText(text);
    },

    getUnknownKanjiTokenCount(text: string) {
        const input = document.getElementById("subtitleComprehensionCountKana") as HTMLInputElement | null;
        return getUnknownKanjiTokenCountForText(text, { includeKanaWords: input?.checked });
    }
};
