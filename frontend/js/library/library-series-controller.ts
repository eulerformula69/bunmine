import { displayTitle } from "./series-titles.js";
import { coverImage } from "../core/elements.js";
import { formatTime } from "../core/formatters.js";
import { safeWebUrl } from "../core/safe-url.js";
import { lt } from "./library-i18n.js";
import { LibraryEpisodeView, LibrarySeriesView, LibrarySeriesStatus } from "./library-types.js";
import { LibraryPresentation } from "./library-presentation.js";
import { episodeNumber } from "./library-episode-view.js";
import { currentOpenedEpisodesState, currentOpenedSeriesState } from "./library-state.js";
import { libraryGetSeries } from "./library-api.js";
import { catalogView, episodeList, fileList, libraryHeader, seriesCurrentEpisode, seriesDetailCover, seriesPrimaryAction, seriesStats, seriesStatus, seriesTitle, seriesView } from "./library-dom.js";

export function statusLabel(status: LibrarySeriesStatus) { return lt(status === "not-started" ? "notStarted" : status); }

export function linkStatusIcon(status: string | undefined) {
    if (status === "linked") return "/icons/chain-ok.svg";
    if (status === "partial") return "/icons/chain-missing.svg";
    return "/icons/chain-broken.svg";
}

export function linkStatusTitle(status: string | undefined) {
    return lt(status === "linked" ? "allLinked" : status === "partial" ? "partiallyLinked" : "missingFiles");
}

interface SeriesControllerHandlers {
    renderEpisodeRow: (episode: LibraryEpisodeView) => HTMLElement;
    renderFiles: () => void;
    showError: (error: unknown) => void;
}

export function createSeriesController(handlers: SeriesControllerHandlers) {
    async function openSeries(seriesId: string | number, updateHash = true) {
        catalogView.classList.add("hidden");
        seriesView.classList.remove("hidden");
        libraryHeader.classList.add("hidden");
        document.body.classList.add("series-route");
        seriesTitle.textContent = lt("loading");
        episodeList.replaceChildren();
        fileList.replaceChildren();
        const { response, data } = await libraryGetSeries(seriesId);
        if (!response.ok || data.error || !data.series) throw new Error(String(data.error || lt("couldNotLoadSeries")));
        currentOpenedEpisodesState.value = (data.episodes || []) as LibraryEpisodeView[];
        const episodes = currentOpenedEpisodesState.value.filter((item) => !item.isIgnored);
        currentOpenedSeriesState.value = {
            ...(data.series as LibrarySeriesView),
            completedEpisodes: episodes.filter(item => item.completed).length,
            inProgressEpisodes: episodes.filter(item => LibraryPresentation.episodeCanResume(item)).length,
        };
        const series = currentOpenedSeriesState.value;
        const status = LibraryPresentation.seriesStatus(series);
        const primary = LibraryPresentation.primaryAction(series, currentOpenedEpisodesState.value);
        const target = episodes.find(item => item.id === primary.episodeId);
        const current = primary.kind === "open" ? undefined : target;
        seriesTitle.replaceChildren();
        const titleIcon = document.createElement("img");
        titleIcon.className = "series-link-status-icon";
        titleIcon.src = linkStatusIcon(series.linkStatus);
        titleIcon.alt = linkStatusTitle(series.linkStatus);
        titleIcon.title = linkStatusTitle(series.linkStatus);
        const titleText = document.createElement("span");
        titleText.textContent = displayTitle(series);
        seriesTitle.append(titleIcon, titleText);
        seriesStatus.textContent = statusLabel(status);
        seriesStats.textContent = lt("detailProgress", { watched: series.completedEpisodes, total: series.episodesCount || 0 });
        if (current) {
            seriesCurrentEpisode.textContent = lt("currentEpisode", { number: episodeNumber(current, true) });
            if (LibraryPresentation.episodeCanResume(current)) {
                seriesCurrentEpisode.append(" · " + lt("continueAt", { time: formatTime(current.currentTimeSeconds, "duration") }));
            }
        } else {
            seriesCurrentEpisode.textContent = lt(episodes.some(item => !item.completed)
                ? "seriesNoPlayableEpisode" : "allEpisodesCompleted");
        }
        seriesPrimaryAction.textContent = lt(primary.kind === "start" ? "startWatching" : primary.kind === "continue" ? "continueWatching" : "openEpisodes");
        seriesPrimaryAction.href = target?.playerUrl || "#episodes";
        seriesDetailCover.replaceChildren(coverImage(safeWebUrl(series.coverUrl || ""), series.title.slice(0, 1)));
        episodeList.replaceChildren(...episodes.map(handlers.renderEpisodeRow));
        handlers.renderFiles();
        document.dispatchEvent(new Event("coverage-series-changed"));
        if (updateHash) history.pushState({ seriesId: series.id }, "", `#series=${encodeURIComponent(series.id)}`);
        window.scrollTo({ top: 0 });
    }

    function closeSeriesView(updateHash = true) {
        seriesView.classList.add("hidden");
        catalogView.classList.remove("hidden");
        libraryHeader.classList.remove("hidden");
        document.body.classList.remove("series-route");
        currentOpenedSeriesState.value = null;
        document.dispatchEvent(new Event("coverage-series-changed"));
        currentOpenedEpisodesState.value = [];
        if (updateHash) history.pushState({}, "", location.pathname);
    }

    function openSeriesFromHash() {
        const match = location.hash.match(/^#series=(\d+)/);
        if (match && (!currentOpenedSeriesState.value || String(currentOpenedSeriesState.value.id) !== match[1])) openSeries(match[1], false).catch(handlers.showError);
        else if (!match && !seriesView.classList.contains("hidden")) closeSeriesView(false);
    }

    return { openSeries, closeSeriesView, openSeriesFromHash };
}
