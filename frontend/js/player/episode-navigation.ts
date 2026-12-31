import { setSeriesNames } from "../highlighter/anki-match-model.js";
import { rerenderCurrentSubtitleWithAnkiHighlighter } from "../highlighter/anki-highlighter.js";
import { logger } from "../core/logger.js";
import { requiredElement } from "../core/dom.js";
import { LibraryPlaybackPayload } from "../types/runtime-types.js";

import { apiJson } from "../core/api.js";

import { LibrarySeriesDetailResponse } from "../types/api.js";

let activeSeriesId = '';
let namesRevision = 0;
export async function excludePlayerSeriesName(name: string): Promise<void> {
    const id = activeSeriesId;
    if (!id) throw new Error('No active series');
    const revision = episodeNavigationRevisionState.value;
    const requestRevision = ++namesRevision;
    const { response, data } = await apiJson<{ names: string[] }>(`/library/series/${encodeURIComponent(id)}/names`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }),
    });
    if (!response.ok) throw new Error('Could not save name');
    if (revision !== episodeNavigationRevisionState.value || requestRevision !== namesRevision) return;
    setSeriesNames(data.names);
    rerenderCurrentSubtitleWithAnkiHighlighter();
    document.dispatchEvent(new CustomEvent('series-names-changed', { detail: data.names }));
}

export const episodeNavigationRevisionState = { value: 0 };

export function resetEpisodeNavigation(): void {
    episodeNavigationRevisionState.value += 1;
    activeSeriesId = '';
    namesRevision++;
    setSeriesNames([]);
    requiredElement(document.getElementById("episodeNavigation")).hidden = true;
    requiredElement(document.getElementById("nextEpisodeLink") as HTMLAnchorElement | null).hidden = true;
}

export async function updateEpisodeNavigation(playback: LibraryPlaybackPayload): Promise<void> {
    resetEpisodeNavigation();
    if (!playback.seriesId || !playback.episodeId) return;
    activeSeriesId = String(playback.seriesId);
    const requestRevision = ++namesRevision;
    const revision = episodeNavigationRevisionState.value;
    const navigation = requiredElement(document.getElementById("episodeNavigation"));
    const allEpisodes = document.getElementById("allEpisodesLink") as HTMLAnchorElement;
    const nextEpisode = requiredElement(document.getElementById("nextEpisodeLink") as HTMLAnchorElement | null) as HTMLAnchorElement;
    allEpisodes.href = `/library-page#series=${encodeURIComponent(playback.seriesId)}`;
    allEpisodes.title = playback.seriesTitle || "";
    navigation.hidden = false;
    if (!document.documentElement.hasAttribute("data-lan")) {
        void apiJson<{ names?: string[] }>(`/library/series/${encodeURIComponent(playback.seriesId)}/names`).then(({ response, data }) => {
            if (revision !== episodeNavigationRevisionState.value || requestRevision !== namesRevision || !response.ok) return;
            setSeriesNames(data.names ?? []);
            rerenderCurrentSubtitleWithAnkiHighlighter();
        }).catch(error => logger.warn('Could not load series names:', error));
    }

    try {
        const { response, data } = await apiJson<LibrarySeriesDetailResponse>(
            `/library/series/${encodeURIComponent(playback.seriesId)}`
        );
        if (revision !== episodeNavigationRevisionState.value) return;
        if (!response.ok || data.error) throw new Error("Could not load episode navigation");
        const episodes = data.episodes || [];
        const index = episodes.findIndex((episode) => String(episode.id) === String(playback.episodeId));
        const next = index >= 0 ? episodes.slice(index + 1).find((episode) => !episode.isIgnored) : undefined;
        // Keep the library order and never skip an episode with a missing video.
        if (!next?.hasVideo || !next.playerUrl) return;
        nextEpisode.href = next.playerUrl;
        nextEpisode.title = next.title || "";
        nextEpisode.hidden = false;
    } catch (error) {
        logger.warn("Could not load episode navigation:", error);
    }
}
