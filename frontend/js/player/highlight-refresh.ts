import { t } from "../core/translate.js";
import { state } from "../core/state.js";
import { refreshHighlightSettings, setAnkiHighlightRefreshStatus } from "../core/highlight-refresh.js";
export { setAnkiHighlightRefreshStatus } from "../core/highlight-refresh.js";
import { reportError } from "./toast.js";


import { refreshKnownAnkiWordsFromAnki } from "../highlighter/word-index-sync.js";

import { getCurrentSubtitle } from "../subtitles/timing.js";

import { ensureStatusesForSubtitleText } from "../highlighter/anki-highlighter.js";

import { prefetchRuntimeStatusesForAllSubtitles } from "./controllers.js";

export async function refreshHighlightWords() {
    state.runtimePrefetchAllRunId += 1;

    state.runtimePrefetchWindowStart = -1;
    state.runtimePrefetchWindowEnd = -1;
    state.runtimeNextPrefetchStart = 0;
    state.runtimeHighlightPrefetchReady = false;

    if (!await refreshHighlightSettings(refreshKnownAnkiWordsFromAnki)) return;

    const sub = getCurrentSubtitle?.();

    if (sub?.text) {
        ensureStatusesForSubtitleText(sub.text).catch((err) => {
            reportError(err, {key: "toastRuntimeHighlighterFailed", log: "Snapshot highlighter failed:",
                status: message => setAnkiHighlightRefreshStatus(t("ankiHighlightRefreshStatusRepaintFailed", {message}), "error")});
        });
    }

    prefetchRuntimeStatusesForAllSubtitles({ silent: true });
}
