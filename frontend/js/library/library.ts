import { showToast, confirmToast } from "../core/notifications.js";
import { isTranslationKey } from "../core/i18n.js";
import { escapeHtml, formatBytes } from "../core/formatters.js";
import { libraryCurrentLangState,loadLibraryLanguage,lt } from "./library-i18n.js";

import { LibraryEpisodeView,LibraryJobData,LibrarySeriesSort,LibrarySeriesView } from "./library-types.js";

import { LibraryPresentation } from "./library-presentation.js";
import { createSeriesCard } from "./library-series-card.js";
import { createEpisodeRow } from "./library-episode-view.js";
import { createFileRow } from "./library-files-view.js";
import { createSeriesController } from "./library-series-controller.js";
import { renderCatalogView } from "./library-catalog-view.js";
import { filterState, orderedSeriesIds, saveLibraryViewState } from "./library-catalog-state.js";

import { currentOpenedEpisodesState,currentOpenedSeriesState,librarySeriesState } from "./library-state.js";

import { coverModal,coverModalSubtitle,coverModalTitle,coverResults,coverSearchBtn,coverSearchInput,fileList,librarySummary,subtitleModal,subtitleModalSubtitle,subtitleModalTitle,subtitleResults,subtitleSearchBtn,subtitleSearchInput } from "./library-dom.js";

import { libraryChooseFolder,libraryDeleteMissingEpisode,libraryDeleteSeries,libraryGetSeries,libraryListSeries,libraryRelinkSeries,librarySearchEpisodeSubtitles,librarySearchSeriesCover,librarySelectEpisodeSubtitle,librarySelectSeriesCover,librarySetEpisodeCompleted,libraryStartJob } from "./library-api.js";


import { seriesSubtitleButtons } from "./series-subtitles.js";
import { createLibrarySubtitleController } from "./library-subtitle-controller.js";
import { pollLibraryJob } from "./job-polling.js";

import { createLibraryCoverController } from "./library-cover-controller.js";
import { librarySetEpisodeIgnored } from "./library-api.js";

export function applyLibraryLanguage(language = loadLibraryLanguage()) {
    libraryCurrentLangState.value = language;
    document.documentElement.lang = libraryCurrentLangState.value;
    document.title = lt("libraryTitle");
    document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((element) => {
        const key = element.dataset.i18n;
        if (key && isTranslationKey(key)) element.textContent = lt(key);
    });
    for (const attribute of ["aria-label", "title"]) {
        document.querySelectorAll<HTMLElement>(`[data-i18n-${attribute}]`).forEach(element => {
            const key = element.getAttribute(`data-i18n-${attribute}`);
            if (key) element.setAttribute(attribute, lt(key as Parameters<typeof lt>[0]));
        });
    }
    document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((element) => {
        const key = element.dataset.i18nPlaceholder || "";
        if (isTranslationKey(key)) element.placeholder = lt(key);
    });
}

export { LIBRARY_VIEW_STATE_KEY, VALID_FILTERS, VALID_SORTS, loadLibraryViewState, saveLibraryViewState, filterState } from "./library-catalog-state.js";

export function setLibrarySort(sort: LibrarySeriesSort) {
    if (sort === "fixed") filterState.fixedOrder ??= orderedSeriesIds();
    filterState.sort = sort;
    saveLibraryViewState();
    renderCatalog();
}




export { statusLabel, linkStatusIcon, linkStatusTitle } from "./library-series-controller.js";

export { FILTER_GROUPS, SORT_ITEMS, filterCount, renderFilters } from "./library-catalog-view.js";

export function renderCatalog() {
    renderCatalogView(renderSeriesCard);
}

export function renderSeriesCard(item: LibrarySeriesView) {
    const status = LibraryPresentation.seriesStatus(item);
    const open = () => openSeries(item.id);
    const play = async () => {
        if (status !== "completed") {
            const { response, data } = await libraryGetSeries(item.id);
            if (!response.ok || data.error || !data.series) throw new Error(String(data.error || lt("couldNotLoadSeries")));
            const episodes = (data.episodes || []).filter((episode) => !episode.isIgnored) as LibraryEpisodeView[];
            const series = { ...item, ...data.series, completedEpisodes: episodes.filter((episode) => episode.completed).length } as LibrarySeriesView;
            const primary = LibraryPresentation.primaryAction(series, episodes);
            const playerUrl = episodes.find((episode) => episode.id === primary.episodeId)?.playerUrl;
            if (primary.kind !== "open" && playerUrl) {
                location.href = playerUrl;
                return;
            }
        }
        await openSeries(item.id);
    };
    return createSeriesCard(item, open, play, showError);
}

export async function loadLibrarySeries() {
    librarySummary.textContent = lt("loading");
    const { response, data } = await libraryListSeries();
    if (!response.ok || data.error) throw new Error(String(data.error || lt("couldNotLoadLibrary")));
    librarySeriesState.value = (Array.isArray(data.series) ? data.series : []) as LibrarySeriesView[];
    if (filterState.sort === "fixed") {
        filterState.fixedOrder = orderedSeriesIds();
        saveLibraryViewState();
    }
    const total = librarySeriesState.value.reduce((sum, item) => sum + Number(item.episodesCount || 0), 0);
    const watched = librarySeriesState.value.reduce((sum, item) => sum + Number(item.completedEpisodes || 0), 0);
    librarySummary.textContent = lt("seriesSummary", { count: librarySeriesState.value.length, watched, total });
    renderCatalog();
    openSeriesFromHash();
}

export { episodeNumber, episodeState } from "./library-episode-view.js";

export function renderEpisodeRow(episode: LibraryEpisodeView) {
    return createEpisodeRow(episode, toggleEpisodeCompleted);
}

function refreshSubtitleButtons() {
    fileList.querySelector(".series-subtitles")?.remove();
    const series = currentOpenedSeriesState.value;
    if (!series) return;
    const buttons = seriesSubtitleButtons(series.id, currentOpenedEpisodesState.value, fileList, renderFiles, showError);
    if (buttons) fileList.prepend(buttons);
}

function renderFiles() {
    fileList.replaceChildren(...currentOpenedEpisodesState.value.map(renderFileRow));
    refreshSubtitleButtons();
}

export function renderFileRow(episode: LibraryEpisodeView) {
    return createFileRow(episode, { showError, refreshSubtitleButtons, openSubtitle: (item, row) => subtitleController.open(item, row), toggleEpisodeIgnored, deleteMissingEpisode });
}

const seriesController = createSeriesController({ renderEpisodeRow, renderFiles, showError });
export const { openSeries, closeSeriesView, openSeriesFromHash } = seriesController;

export async function toggleEpisodeCompleted(episode: LibraryEpisodeView, checkbox: HTMLInputElement) {
    checkbox.disabled = true;
    try {
        const { response, data } = await librarySetEpisodeCompleted(episode.id, checkbox.checked);
        if (!response.ok || data.error) throw new Error(String(data.error || lt("couldNotUpdateEpisodeStatus")));
        episode.completed = checkbox.checked;
        if (currentOpenedSeriesState.value) await openSeries(currentOpenedSeriesState.value.id, false);
        await loadLibrarySeries();
    } catch (error) { checkbox.checked = !checkbox.checked; showError(error); }
    finally { checkbox.disabled = false; }
}

export async function toggleEpisodeIgnored(episode: LibraryEpisodeView, button: HTMLButtonElement) {
    button.disabled = true;
    try {
        const { response, data } = await librarySetEpisodeIgnored(episode.id, !episode.isIgnored);
        if (!response.ok || data.error) throw new Error(String(data.error || lt("couldNotUpdateEpisodeStatus")));
        episode.isIgnored = !episode.isIgnored;
        if (currentOpenedSeriesState.value) await openSeries(currentOpenedSeriesState.value.id, false);
        await loadLibrarySeries();
    } catch (error) { showError(error); }
    finally { button.disabled = false; }
}

export async function deleteMissingEpisode(episode: LibraryEpisodeView) {
    if (!await confirmToast(lt("deleteMissingEpisodeConfirm", { title: episode.title || lt("untitled") }), lt("deleteMissingEpisode"), lt("cancel"))) return;
    const { response, data } = await libraryDeleteMissingEpisode(episode.id);
    if (!response.ok || data.error) throw new Error(String(data.error || lt("deleteMissingEpisodeFailed")));
    if (currentOpenedSeriesState.value) await openSeries(currentOpenedSeriesState.value.id, false);
    await loadLibrarySeries();
}

export async function chooseLocalFolder(initialPath = "") {
    const { response, data } = await libraryChooseFolder(initialPath);
    if (!response.ok || data.error) throw new Error(String(data.error || lt("openFolderDialogFailed")));
    return data.cancelled || !data.path ? null : String(data.path);
}

export async function startAndPollLibraryJob(
    requestPath: string,
    requestOptions: RequestInit = {},
    failureMessage = lt("scanFailed"),
    onProgress?: (progress: { processed: number; total: number | null }) => void,
) {
    const { response, data } = await libraryStartJob(requestPath, requestOptions);
    if (!response.ok || data.error) throw new Error(String(data.error || failureMessage));
    const jobId = (data as LibraryJobData).job?.id;
    if (!jobId) return data;
    return pollLibraryJob(jobId, {failureMessage, signal: requestOptions.signal || undefined, onProgress});
}

export async function addAnimeFromPath() {
    const path = await chooseLocalFolder();
    if (!path) return;
    await startAndPollLibraryJob("/library/scan-path", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) }, lt("addAnimeFailed"));
    await loadLibrarySeries();
}

export async function deleteSeriesFromLibrary(seriesId: string | number, title?: string) {
    if (!await confirmToast(lt("deleteSeriesConfirm", { title: title || currentOpenedSeriesState.value?.title || lt("untitled") }), lt("libraryRemoveTitle"), lt("cancel"))) return;
    const { response, data } = await libraryDeleteSeries(seriesId);
    if (!response.ok || data.error) throw new Error(String(data.error || lt("deleteSeriesFailed")));
    closeSeriesView();
    await loadLibrarySeries();
}

export async function relinkCurrentSeriesFiles() {
    if (!currentOpenedSeriesState.value) return;
    const path = await chooseLocalFolder();
    if (!path) return;
    const { response, data } = await libraryRelinkSeries(currentOpenedSeriesState.value.id, { path });
    if (!response.ok || data.error) throw new Error(String(data.error || lt("relinkFailed")));
    await openSeries(currentOpenedSeriesState.value.id, false);
    await loadLibrarySeries();
}

export function refreshCurrentSeriesLinkStatus() {
    if (!currentOpenedSeriesState.value) return;
    currentOpenedSeriesState.value.linkStatus = LibraryPresentation.linkStatus(currentOpenedEpisodesState.value);
}

export const subtitleController = createLibrarySubtitleController({ modal: subtitleModal, title: subtitleModalTitle, subtitle: subtitleModalSubtitle, searchInput: subtitleSearchInput, searchButton: subtitleSearchBtn, results: subtitleResults, getSeries: () => currentOpenedSeriesState.value, translate: lt, escapeHtml, formatBytes, search: librarySearchEpisodeSubtitles, select: librarySelectEpisodeSubtitle, refreshSeriesStatus: refreshCurrentSeriesLinkStatus, refreshRow: renderFiles, reportError: showError });




export const coverController = createLibraryCoverController({ modal: coverModal, title: coverModalTitle, subtitle: coverModalSubtitle, searchInput: coverSearchInput, searchButton: coverSearchBtn, results: coverResults, translate: lt, escapeHtml, search: librarySearchSeriesCover, select: librarySelectSeriesCover, reload: async () => { await loadLibrarySeries(); if (currentOpenedSeriesState.value) await openSeries(currentOpenedSeriesState.value.id, false); }, reportError: showError });




export function showError(error: unknown) { showToast(error instanceof Error ? error.message : String(error), "error", 6000); }
