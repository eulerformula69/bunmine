import { logger } from "../core/logger.js";
import { BunmineState } from "../core/state.js";

import { RuntimeSubtitleCue } from "../subtitles/model.js";

export interface RuntimePrefetchOptions {
    state: BunmineState;
    getSubtitles: () => RuntimeSubtitleCue[];
    getCurrentSubtitle: () => RuntimeSubtitleCue | null | undefined;
    loadWordIndexes: () => Promise<unknown>;
    loadTokenizer: () => Promise<unknown>;
    analyzeTexts?: (texts: string[], isCurrent: () => boolean) => Promise<void>;
    collectCandidates: (text: string) => string[];
    hasStatus: (candidate: string) => boolean;
    ensureStatuses: (candidates: string[], options: { silent: boolean }) => Promise<unknown>;
    rerender: () => void;
    delay?: (milliseconds: number) => Promise<void>;
}

export function createRuntimePrefetchController(options: RuntimePrefetchOptions) {
    const delay = options.delay || ((milliseconds) => new Promise<void>((resolve) => {
        setTimeout(resolve, milliseconds);
    }));

    let activeRun: number | undefined;
    let prefetchingEpisode: RuntimeSubtitleCue[] | undefined;

    async function prefetch({ silent: _silent = true, startIndex = null }: {
        silent?: boolean;
        startIndex?: number | null;
    } = {}): Promise<void> {
        const subtitles = options.getSubtitles();
        const state = options.state;
        if (!subtitles.length || activeRun === state.runtimePrefetchAllRunId) return;

        const runId = ++state.runtimePrefetchAllRunId;
        activeRun = runId;
        state.runtimePrefetchAllInProgress = true;
        state.runtimeHighlightPrefetchReady = false;

        try {
            await options.loadWordIndexes();
            await options.loadTokenizer().catch((error) => logger.warn("Japanese tokenizer failed:", error));
            if (runId !== state.runtimePrefetchAllRunId) return;

            let currentIndex = Number.isInteger(startIndex)
                ? Number(startIndex)
                : subtitles.indexOf(options.getCurrentSubtitle() as RuntimeSubtitleCue);
            if (currentIndex < 0) currentIndex = 0;

            const start = Math.max(0, currentIndex);
            const end = Math.min(subtitles.length - 1, start + 19);
            state.runtimePrefetchWindowStart = start;
            state.runtimePrefetchWindowEnd = end;
            state.runtimeNextPrefetchStart = end + 1;

            const window = subtitles.slice(start, end + 1);
            const isCurrent = () => subtitles === options.getSubtitles();
            let analysisReady = false;
            if (options.analyzeTexts) {
                try {
                    await options.analyzeTexts(window.map((subtitle) => subtitle.text), isCurrent);
                    analysisReady = true;
                } catch (error) {
                    logger.warn("Japanese subtitle analysis failed:", error);
                }
            }

            const candidates = new Set<string>();
            for (const subtitle of window) {
                if (runId !== state.runtimePrefetchAllRunId) return;
                if (!subtitle?.text) continue;
                for (const candidate of options.collectCandidates(subtitle.text)) {
                    if (!options.hasStatus(candidate)) candidates.add(candidate);
                }
            }

            const pending = [...candidates];
            for (let index = 0; index < pending.length; index += 100) {
                if (runId !== state.runtimePrefetchAllRunId) return;
                await options.ensureStatuses(pending.slice(index, index + 100), { silent: true });
                await delay(50);
            }

            if (runId === state.runtimePrefetchAllRunId) {
                state.runtimeHighlightPrefetchReady = true;
                options.rerender();
                if (analysisReady && options.analyzeTexts && prefetchingEpisode !== subtitles) {
                    prefetchingEpisode = subtitles;
                    void options.analyzeTexts(subtitles.map((subtitle) => subtitle.text), isCurrent)
                        .then(() => { if (isCurrent()) options.rerender(); })
                        .catch((error) => {
                            if (prefetchingEpisode === subtitles) prefetchingEpisode = undefined;
                            logger.warn("Japanese episode analysis failed:", error);
                        });
                }
            }
        } catch (error) {
            logger.warn("Runtime batch prefetch failed:", error);
        } finally {
            if (activeRun === runId) {
                activeRun = undefined;
                state.runtimePrefetchAllInProgress = false;
            }
        }
    }

    return { prefetch };
}
