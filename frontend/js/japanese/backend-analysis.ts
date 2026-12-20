import { buildLexicalHighlightSpans, type CandidateSpan } from "../highlighter/anki-match-model.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";

import { isCompleteLexicalAnalysis, type LexicalUnit } from "./lexical-unit.js";

export type JapaneseAnalysisState = "pending" | "complete" | "incomplete" | "error";

export interface JapaneseAnalysisVersion {
    analysisVersion: string;
    dictionaryVersion: string;
    tokenizerVersion: string;
}

export interface JapaneseAnalysis {
    tokens: LexicalUnit[];
    spans: CandidateSpan[];
    source: "sudachi";
    complete: boolean;
    version?: JapaneseAnalysisVersion;
}

type WireUnit = Omit<LexicalUnit, "role"> & { role?: LexicalUnit["role"]; content?: boolean };
interface WireAnalysis {
    text: string;
    tokens: WireUnit[];
    evidence?: CandidateSpan[];
    spans?: Array<{start: number; end: number; candidates: string[]}>;
}

const MAX_CACHED_TEXTS = 6000;
const cache = new Map<string, JapaneseAnalysis>();
// Only the active track can retain entries beyond the shared cache limit.
let trackTexts = new Set<string>();
const trackCache = new Map<string, JapaneseAnalysis>();

export function setAnalysisTrack(texts: string[]) {
    trackTexts = new Set(texts);
    trackCache.clear();
    for (const text of trackTexts) {
        const analysis = cache.get(text);
        if (analysis) trackCache.set(text, analysis);
    }
}

const inFlight = new Map<string, Promise<void>>();
const failed = new Set<string>();
let activeVersion: string | undefined;
let generation = 0;
let lastVerified = 0;
const VERSION_CHECK_MS = 5 * 60_000;

export function getJapaneseAnalysisState(text: string): JapaneseAnalysisState | undefined {
    if (inFlight.has(text)) return "pending";
    const analysis = getJapaneseAnalysisSync(text);
    if (analysis) return analysis.complete ? "complete" : "incomplete";
    return failed.has(text) ? "error" : undefined;
}

export function getJapaneseAnalysisSync(text: string): JapaneseAnalysis | undefined {
    return trackCache.get(text) ?? cache.get(text);
}

const visibleRequests = new Set<Promise<void>>();
let backgroundQueue = Promise.resolve();

export async function prefetchJapaneseAnalysis(
    texts: string[], isCurrent = () => true, priority: "visible" | "background" = "visible"
): Promise<void> {
    if (priority === "background") {
        const job = backgroundQueue.then(() => runBatches(texts, isCurrent, priority));
        backgroundQueue = job.catch(() => {});
        return job;
    }
    const job = runBatches(texts, isCurrent, priority);
    visibleRequests.add(job);
    try {
        await job;
    } finally {
        visibleRequests.delete(job);
    }
}

async function runBatches(
    texts: string[], isCurrent = () => true, priority: "visible" | "background" = "visible"
): Promise<void> {
    const unique = [...new Set(texts.filter((text) => text && Array.from(text).length <= 2000))];

    const batchSize = priority === "background" ? 20 : 200;
    for (let index = 0; index < unique.length && isCurrent(); index += batchSize) {
        if (priority === "background") {
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            while (visibleRequests.size && isCurrent()) await Promise.allSettled(visibleRequests);
            if (!isCurrent()) return;
        }
        const batch = unique.slice(index, index + batchSize);
        if (activeVersion && Date.now() - lastVerified >= VERSION_CHECK_MS && !inFlight.size) {
            await prefetchVersion(batch[0]);
            if (!isCurrent()) return;
        }
        const missing = batch.filter((text) => !getJapaneseAnalysisSync(text)?.complete && !inFlight.has(text));
        if (missing.length) {
            for (const text of missing) failed.delete(text);
            const request = fetchBatch(missing).catch((error: unknown) => {
                for (const text of missing) {
                    if (!getJapaneseAnalysisSync(text)) failed.add(text);
                }
                while (failed.size > MAX_CACHED_TEXTS) {
                    const oldest = failed.values().next();
                    if (oldest.done) break;
                    failed.delete(oldest.value);
                }
                throw error;
            }).finally(() => {
                for (const text of missing) inFlight.delete(text);
            });
            for (const text of missing) inFlight.set(text, request);
        }
        await Promise.all([...new Set(batch.map((text) => inFlight.get(text)).filter(
            (request): request is Promise<void> => request !== undefined
        ))]);
    }
}

async function prefetchVersion(text: string) {
    const request = fetchBatch([text]).finally(() => inFlight.delete(text));
    inFlight.set(text, request);
    await request;
}

async function fetchBatch(missing: string[]): Promise<void> {
    const requestGeneration = generation;
    const { response, data } = await apiJson<Partial<JapaneseAnalysisVersion> & { items?: WireAnalysis[] }>("/japanese/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ texts: missing, includeEvidence: true })
    });
    if (!response.ok || !Array.isArray(data.items)) {
        throw new Error(getApiErrorMessage(data, "Japanese analysis failed"));
    }

    const metadata = [data.analysisVersion, data.dictionaryVersion, data.tokenizerVersion];
    if (metadata.some(value => value !== undefined) && !metadata.every(value => typeof value === "string" && value.trim())) {
        throw new Error("Invalid Japanese analysis version");
    }
    const version = data.analysisVersion && data.dictionaryVersion && data.tokenizerVersion
        ? { analysisVersion: data.analysisVersion, dictionaryVersion: data.dictionaryVersion,
            tokenizerVersion: data.tokenizerVersion }
        : undefined;
    const versionKey = version ? JSON.stringify(version) : "legacy";
    if (requestGeneration !== generation && activeVersion !== versionKey) {
        throw new Error("Stale Japanese analysis response");
    }
    const returned = new Set(data.items.map(({ text }) => text));
    if (missing.some((text) => !returned.has(text))) {
        throw new Error("Japanese analysis response is missing requested texts");
    }
    const staged = new Map<string, JapaneseAnalysis>();
    for (const { text, tokens, spans, evidence } of data.items) {
        if (!missing.includes(text)) continue;
        if (staged.has(text) || !Array.isArray(tokens)) throw new Error("Invalid analysis item");
        let end = 0;
        for (const token of tokens) {
            if (!token || !Number.isInteger(token.start) || !Number.isInteger(token.end)
                || token.start < end || token.end <= token.start || token.end > text.length
                || text.slice(token.start, token.end) !== token.surface
                || (token.pos != null && (!Array.isArray(token.pos) || token.pos.some((p: unknown) => typeof p !== "string")))
                || [token.lemma, token.normalized, token.variant, token.reading, token.conjugation, token.equivalentReading]
                    .some(value => value != null && typeof value !== "string")
                || (token.equivalents != null && (!Array.isArray(token.equivalents)
                    || token.equivalents.some(value => typeof value !== "string")))
                || (token.role == null ? typeof token.content !== "boolean"
                    : !["lexical", "particle", "auxiliary", "interjection", "grammar", "suffix",
                        "nominal_function", "nonlexical", "uncertain"].includes(token.role))) {
                throw new Error("Invalid Japanese token");
            }
            end = token.end;
        }
        const units = tokens.map(({ role, content, ...token }): LexicalUnit => ({
            ...token, role: role ?? (content ? "lexical" : "uncertain"),
            conjugation: token.conjugation ?? token.pos?.[5]
        }));
        if (evidence !== undefined && (!Array.isArray(evidence) || evidence.some(span =>
            !Number.isInteger(span.first) || !Number.isInteger(span.last) || span.first > span.last
            || units[span.first]?.start !== span.start || units[span.last]?.end !== span.end
            || !["word", "conjugation", "compound", "verbal-noun", "case-expression", "discourse"].includes(span.basis)
            || !Array.isArray(span.forms) || span.forms.some(form => typeof form.key !== "string"
                || !["exact", "lemma", "normalized", "variant"].includes(form.kind))
            || (span.equivalentKeys != null && (!Array.isArray(span.equivalentKeys)
                || span.equivalentKeys.some(key => typeof key !== "string")))
            || !Array.isArray(span.coveredUnitIndices) || span.coveredUnitIndices.some((i: number) =>
                !Number.isInteger(i) || i < span.first || i > span.last || units[i]?.role !== "lexical")
        ))) throw new Error("Invalid Japanese candidate");
        const candidates = evidence ?? buildLexicalHighlightSpans(units);
        // Old responses have precomputed candidates. Only import aliases for a single token.
        if (spans && tokens.some(({ role }) => !role)) {
            for (const candidate of candidates) {
                if (candidate.first !== candidate.last) continue;
                const legacy = spans.find(({ start, end }) => start === candidate.start && end === candidate.end);
                for (const key of legacy?.candidates ?? []) candidate.forms.push({ key, kind: "normalized" });
            }
        }
        staged.set(text, { tokens: units, spans: candidates, source: "sudachi", complete: isCompleteLexicalAnalysis(text, units), version });
    }
    if (activeVersion !== versionKey) {
        cache.clear();
        trackCache.clear();
        failed.clear();
        activeVersion = versionKey;
        generation++;
    }
    lastVerified = Date.now();
    for (const [text, analysis] of staged) {
        cache.set(text, analysis);
        if (trackTexts.has(text)) trackCache.set(text, analysis);
    }
    while (cache.size > MAX_CACHED_TEXTS) {
        const oldest = cache.keys().next();
        if (oldest.done) break;
        cache.delete(oldest.value);
    }
}
