import { el, coverImage } from "../core/elements.js";
import { showToast, confirmToast } from "../core/notifications.js";
import { TranslationKey, isTranslationKey } from "../core/i18n.js";
import { escapeHtml, formatBytes, formatTime } from "../core/formatters.js";
import { safeWebUrl } from "../core/safe-url.js";
import { libraryCurrentLangState,loadLibraryLanguage,lt } from "./library-i18n.js";

import { LibraryEpisodeView,LibraryFilterState,LibraryJobData,LibrarySeriesFilter,LibrarySeriesSort,LibrarySeriesStatus,LibrarySeriesView } from "./library-types.js";

import { LibraryPresentation } from "./library-presentation.js";

import { currentOpenedEpisodesState,currentOpenedSeriesState,librarySeriesState } from "./library-state.js";

import { catalogEmpty,catalogResultSummary,catalogView,coverModal,coverModalSubtitle,coverModalTitle,coverResults,coverSearchBtn,coverSearchInput,episodeList,fileList,libraryFilters,librarySortSelect,libraryHeader,librarySummary,seriesCurrentEpisode,seriesDetailCover,seriesGrid,seriesPrimaryAction,seriesStats,seriesStatus,seriesTitle,seriesView,subtitleModal,subtitleModalSubtitle,subtitleModalTitle,subtitleResults,subtitleSearchBtn,subtitleSearchInput } from "./library-dom.js";

import { libraryChooseFolder,libraryDeleteMissingEpisode,libraryDeleteSeries,libraryGetJobStatus,libraryGetSeries,libraryListSeries,libraryRelinkSeries,librarySearchEpisodeSubtitles,librarySearchSeriesCover,librarySelectEpisodeSubtitle,librarySelectSeriesCover,librarySetEpisodeCompleted,libraryStartJob } from "./library-api.js";

import { sleep } from "../core/api.js";

import { seriesSubtitleButtons } from "./series-subtitles.js";
import { subtitleControl, createLibrarySubtitleController } from "./library-subtitle-controller.js";
import { pollLibraryJob } from "./job-polling.js";

import { createLibraryCoverController } from "./library-cover-controller.js";
import { librarySetEpisodeIgnored } from "./library-api.js";

export function applyLibraryLanguage() {
    libraryCurrentLangState.value = loadLibraryLanguage();
    document.documentElement.lang = libraryCurrentLangState.value;
    document.title = lt("libraryTitle");
    document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((element) => {
        const key = element.dataset.i18n;
        if (key && isTranslationKey(key)) element.textContent = lt(key);
    });
    document.querySelectorAll<HTMLInputElement>("[data-i18n-placeholder]").forEach((element) => {
        const key = element.dataset.i18nPlaceholder || "";
        if (isTranslationKey(key)) element.placeholder = lt(key);
    });
}

export const LIBRARY_VIEW_STATE_KEY = "bunmineLibraryViewState";

export const VALID_FILTERS: LibrarySeriesFilter[] = ["all", "watching", "not-started", "completed", "missing-video", "missing-subtitles", "file-problems"];

export const VALID_SORTS: LibrarySeriesSort[] = ["last-watched", "progress", "title", "recently-added", "fixed"];

export function loadLibraryViewState(): LibraryFilterState {
    try {
        const stored = JSON.parse(localStorage.getItem(LIBRARY_VIEW_STATE_KEY) || "{}");
        return {
            filter: VALID_FILTERS.includes(stored.filter) ? stored.filter : "all",
            sort: VALID_SORTS.includes(stored.sort) ? stored.sort : "last-watched",
            query: "",
            fixedOrder: Array.isArray(stored.fixedOrder) ? stored.fixedOrder.filter(Number.isSafeInteger) : undefined,
        };
    } catch {
        return { filter: "all", sort: "last-watched", query: "" };
    }
}

export function saveLibraryViewState() {
    const { filter, sort, fixedOrder } = filterState;
    localStorage.setItem(LIBRARY_VIEW_STATE_KEY, JSON.stringify({ filter, sort, fixedOrder }));
}

export const filterState: LibraryFilterState = loadLibraryViewState();

function orderedSeriesIds() {
    const visibleIds = LibraryPresentation.filterAndSort(
        librarySeriesState.value, { ...filterState, filter: "all", query: "" },
    ).map((item) => item.id);
    return [...new Set([...(filterState.fixedOrder ?? []), ...visibleIds])];
}

export function setLibrarySort(sort: LibrarySeriesSort) {
    if (sort === "fixed") filterState.fixedOrder ??= orderedSeriesIds();
    filterState.sort = sort;
    saveLibraryViewState();
    renderCatalog();
}




export function statusLabel(status: LibrarySeriesStatus) { return lt(status === "not-started" ? "notStarted" : status); }

export function linkStatusIcon(status: string | undefined) {
    if (status === "linked") return "/icons/chain-ok.svg";
    if (status === "partial") return "/icons/chain-missing.svg";
    return "/icons/chain-broken.svg";
}

export function linkStatusTitle(status: string | undefined) {
    return lt(status === "linked" ? "allLinked" : status === "partial" ? "partiallyLinked" : "missingFiles");
}

export const FILTER_GROUPS: Array<{ label: TranslationKey; items: Array<[LibrarySeriesFilter, TranslationKey]> }> = [
    { label: "myLibrary", items: [["all", "all"], ["watching", "watching"], ["not-started", "notStarted"], ["completed", "completed"]] },
    { label: "files", items: [["missing-video", "missingVideo"], ["missing-subtitles", "missingSubtitles"], ["file-problems", "fileProblems"]] },
];

export const SORT_ITEMS: Array<[LibrarySeriesSort, TranslationKey]> = [["last-watched", "recentlyWatched"], ["progress", "byProgress"], ["title", "byTitle"], ["recently-added", "recentlyAdded"], ["fixed", "manualOrder"]];

export function filterCount(filter: LibrarySeriesFilter) {
    return librarySeriesState.value.filter((series) => LibraryPresentation.matchesFilter(series, filter)).length;
}

export function renderFilters() {
    libraryFilters.replaceChildren();
    for (const group of FILTER_GROUPS) {
        const section = document.createElement("section");
        section.className = "filter-group";
        const heading = document.createElement("h3");
        heading.textContent = lt(group.label);
        section.appendChild(heading);
        for (const [filter, label] of group.items) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = filterState.filter === filter ? "active" : "";
            button.dataset.filter = filter;
            button.setAttribute("aria-pressed", String(filterState.filter === filter));
            button.append(el("span", "", lt(label)), el("span", "", filterCount(filter)));
            section.appendChild(button);
        }
        libraryFilters.appendChild(section);
    }
    librarySortSelect.replaceChildren(...SORT_ITEMS.map(([value, label]) => {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = lt(label);
        return option;
    }));
    librarySortSelect.value = filterState.sort;
}

export function renderCatalog() {
    const visible = LibraryPresentation.filterAndSort([...librarySeriesState.value], filterState);
    seriesGrid.replaceChildren(...visible.map((item, index) => {
        const card = renderSeriesCard(item);
        if (filterState.sort !== "fixed" || visible.length < 2) return card;
        const controls = el("div", "series-order-controls");
        for (const [step, arrow, key] of [[-1, "↑", "moveSeriesEarlier"], [1, "↓", "moveSeriesLater"]] as const) {
            const neighbor = visible[index + step];
            const button = el("button", "button small", arrow);
            button.type = "button";
            button.dataset.orderStep = String(step);
            button.disabled = !neighbor;
            button.title = lt(key, { title: item.title });
            button.setAttribute("aria-label", button.title);
            if (neighbor) button.addEventListener("click", () => {
                const order = orderedSeriesIds();
                const from = order.indexOf(item.id);
                const to = order.indexOf(neighbor.id);
                [order[from], order[to]] = [order[to], order[from]];
                filterState.fixedOrder = order;
                saveLibraryViewState();
                renderCatalog();
                const movedCard = seriesGrid.querySelector<HTMLElement>(`[data-series-id="${item.id}"]`);
                const movedButton = movedCard?.nextElementSibling?.querySelector<HTMLButtonElement>(
                    `[data-order-step="${step}"]:enabled`,
                );
                (movedButton ?? movedCard)?.focus();
            });
            controls.appendChild(button);
        }
        const slot = el("div", "series-order-slot");
        slot.append(card, controls);
        return slot;
    }));
    catalogEmpty.classList.toggle("hidden", visible.length > 0);
    catalogResultSummary.textContent = lt("showingSeries", { count: visible.length, total: librarySeriesState.value.length });
    renderFilters();
}

export function renderSeriesCard(item: LibrarySeriesView) {
    const card = document.createElement("article");
    card.className = "series-card";
    card.tabIndex = 0;
    card.setAttribute("role", "link");
    card.setAttribute("aria-label", String(item.title));
    card.dataset.seriesId = String(item.id);
    const total = Number(item.episodesCount || 0);
    const completed = Number(item.completedEpisodes || 0);
    const progress = total ? Math.round(completed / total * 100) : 0;
    const status = LibraryPresentation.seriesStatus(item);
    card.dataset.status = status;
    const cover = el("div", "series-cover");
    cover.append(coverImage(safeWebUrl(item.coverUrl || ""), String(item.title || "?").slice(0, 1)),
        el("span", "card-action", lt(status === "not-started" ? "startWatching" : status === "watching" ? "continueWatching" : "open")));
    const body = el("div", "series-card-body");
    const state = el("p", "series-state", `${statusLabel(status)} · `);
    const completedCount = el("span", "", completed);
    completedCount.dataset.completedEpisodes = "";
    const totalCount = el("span", "", total);
    totalCount.dataset.totalEpisodes = "";
    state.append(completedCount, "/", totalCount);
    const progressBar = el("div", "progress-bar");
    const progressFill = el("span");
    progressFill.style.width = `${progress}%`;
    progressBar.append(progressFill);
    body.append(el("h3", "", item.title), state, progressBar);
    if (Number(item.currentTimeSeconds || 0) > 5 && status === "watching") {
        body.append(el("p", "continue-note", lt("continueAt", { time: formatTime(item.currentTimeSeconds, "duration") })));
    }
    card.append(cover, body);
    const open = async () => {
        if (status === "watching") {
            const { response, data } = await libraryGetSeries(item.id);
            if (!response.ok || data.error || !data.series) throw new Error(String(data.error || lt("couldNotLoadSeries")));
            const episodes = (data.episodes || []).filter((episode) => !episode.isIgnored) as LibraryEpisodeView[];
            const series = { ...item, ...data.series, completedEpisodes: episodes.filter((episode) => episode.completed).length } as LibrarySeriesView;
            const primary = LibraryPresentation.primaryAction(series, episodes);
            const playerUrl = episodes.find((episode) => episode.id === primary.episodeId)?.playerUrl;
            if (primary.kind === "continue" && playerUrl) {
                location.href = playerUrl;
                return;
            }
        }
        await openSeries(item.id);
    };
    card.addEventListener("click", () => { open().catch(showError); });
    card.addEventListener("keydown", (event) => {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open().catch(showError);
    });
    return card;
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

export function episodeNumber(episode: LibraryEpisodeView) {
    return episode.episodeNumber ?? episode.title ?? "—";
}

export function episodeState(episode: LibraryEpisodeView) {
    if (episode.completed) return lt("watched");
    if (Number(episode.currentTimeSeconds || 0) > 5) return lt("inProgress");
    return lt("notWatched");
}

export function renderEpisodeRow(episode: LibraryEpisodeView) {
    const row = document.createElement("article");
    row.className = `episode-row${episode.hasVideo ? " clickable" : ""}`;
    const canResume = LibraryPresentation.episodeCanResume(episode);
    const action = canResume ? lt("continueWatching") : lt("open");
    const main = el("div", "episode-main");
    const details = el("p");
    details.append(el("span", "episode-state", episodeState(episode)));
    if (canResume) {
        details.append(` · ${formatTime(episode.currentTimeSeconds, "duration")}`);
        if (Number(episode.durationSeconds) > 0) details.append(` / ${formatTime(episode.durationSeconds, "duration")}`);
    }
    if (!episode.hasSubtitle) details.append(` · ${lt("noJp")}`);
    if (!episode.hasVideo) details.append(` · ${lt("missingVideo")}`);
    main.append(el("h3", "", episode.title || lt("episodeLabel", { number: episodeNumber(episode) })), details);
    const actions = el("div", "episode-actions");
    const label = el("label", "complete-toggle");
    const checkbox = el("input", "episode-completed-checkbox");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(episode.completed);
    label.append(checkbox, el("span", "", lt("watched")));
    const link = el("a", `button small ${episode.hasVideo ? (canResume ? "primary" : "secondary") : "disabled"}`, action);
    const playerUrl = episode.playerUrl;
    if (playerUrl) link.href = playerUrl;
    actions.append(label, link);
    row.append(el("div", "episode-number", episodeNumber(episode)), main, actions);
    checkbox.addEventListener("click", (event) => event.stopPropagation());
    checkbox.addEventListener("change", () => toggleEpisodeCompleted(episode, checkbox));
    if (episode.hasVideo && playerUrl) row.addEventListener("click", (event) => {
        if (!(event.target as HTMLElement).closest("a,label,button")) location.href = playerUrl;
    });
    return row;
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
    const row = document.createElement("article");
    row.className = "file-row";
    const details = el("div");
    details.append(el("h3", "", episode.isIgnored ? lt("notAnEpisode") : lt("episodeLabel", { number: episodeNumber(episode) })),
        el("p", "", episode.videoFilename || lt("missingVideo")),
        subtitleControl(episode, showError, refreshSubtitleButtons));
    const actions = el("div", "file-actions");
    const subtitleButton = el("button", "button small subtitle-file-action", episode.hasSubtitle ? lt("changeJpSubs") : lt("findJpSubs"));
    subtitleButton.type = "button";
    subtitleButton.disabled = !episode.hasVideo;
    subtitleButton.addEventListener("click", () => subtitleController.open(episode, row));
    const ignoreButton = el("button", "button small ignore-episode-btn", lt(episode.isIgnored ? "countAsEpisode" : "notAnEpisode"));
    ignoreButton.type = "button";
    ignoreButton.setAttribute("aria-pressed", String(Boolean(episode.isIgnored)));
    ignoreButton.title = lt("notAnEpisodeHint");
    ignoreButton.addEventListener("click", () => toggleEpisodeIgnored(episode, ignoreButton));
    if (!episode.isIgnored) actions.append(subtitleButton);
    actions.append(ignoreButton);
    if (!episode.hasVideo && !episode.hasSubtitle) {
        const deleteButton = el("button", "button small danger delete-missing-episode-btn", lt("deleteMissingEpisode"));
        deleteButton.type = "button";
        deleteButton.addEventListener("click", () => deleteMissingEpisode(episode));
        actions.append(deleteButton);
    }
    row.append(details, actions);
    return row;
}

export async function openSeries(seriesId: string | number, updateHash = true) {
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
    currentOpenedSeriesState.value = { ...(data.series as LibrarySeriesView), completedEpisodes: episodes.filter((item) => item.completed).length };
    const series = currentOpenedSeriesState.value;
    const status = LibraryPresentation.seriesStatus(series);
    const primary = LibraryPresentation.primaryAction(series, currentOpenedEpisodesState.value);
    const current = episodes.find((item) => !item.completed && Number(item.currentTimeSeconds || 0) > 5) || episodes.find((item) => !item.completed);
    seriesTitle.replaceChildren();
    const titleIcon = document.createElement("img");
    titleIcon.className = "series-link-status-icon";
    titleIcon.src = linkStatusIcon(series.linkStatus);
    titleIcon.alt = linkStatusTitle(series.linkStatus);
    titleIcon.title = linkStatusTitle(series.linkStatus);
    const titleText = document.createElement("span");
    titleText.textContent = series.title;
    seriesTitle.append(titleIcon, titleText);
    seriesStatus.textContent = statusLabel(status);
    seriesStats.textContent = lt("detailProgress", { watched: series.completedEpisodes, total: series.episodesCount || 0 });
    seriesCurrentEpisode.textContent = current ? lt("currentEpisode", { number: episodeNumber(current) }) : lt("allEpisodesCompleted");
    seriesPrimaryAction.textContent = lt(primary.kind === "start" ? "startWatching" : primary.kind === "continue" ? "continueWatching" : "openEpisodes");
    seriesPrimaryAction.href = episodes.find((episode) => episode.id === primary.episodeId)?.playerUrl || "#episodes";
    seriesDetailCover.replaceChildren(coverImage(safeWebUrl(series.coverUrl || ""), series.title.slice(0, 1)));
    episodeList.replaceChildren(...episodes.map(renderEpisodeRow));
    renderFiles();
    if (updateHash) history.pushState({ seriesId: series.id }, "", `#series=${encodeURIComponent(series.id)}`);
    window.scrollTo({ top: 0 });
}

export function closeSeriesView(updateHash = true) {
    seriesView.classList.add("hidden");
    catalogView.classList.remove("hidden");
    libraryHeader.classList.remove("hidden");
    document.body.classList.remove("series-route");
    currentOpenedSeriesState.value = null;
    currentOpenedEpisodesState.value = [];
    if (updateHash) history.pushState({}, "", location.pathname);
}

export function openSeriesFromHash() {
    const match = location.hash.match(/^#series=(\d+)/);
    if (match && (!currentOpenedSeriesState.value || String(currentOpenedSeriesState.value.id) !== match[1])) openSeries(match[1], false).catch(showError);
    else if (!match && !seriesView.classList.contains("hidden")) closeSeriesView(false);
}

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

export async function startAndPollLibraryJob(requestPath: string, requestOptions: RequestInit = {}, failureMessage = lt("scanFailed")) {
    const { response, data } = await libraryStartJob(requestPath, requestOptions);
    if (!response.ok || data.error) throw new Error(String(data.error || failureMessage));
    const jobId = (data as LibraryJobData).job?.id;
    if (!jobId) return data;
    return pollLibraryJob(jobId, {failureMessage, signal: requestOptions.signal || undefined});
}

export async function addAnimeFromPath() {
    const path = await chooseLocalFolder();
    if (!path) return;
    await startAndPollLibraryJob("/library/scan-path", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ path }) }, lt("addAnimeFailed"));
    await loadLibrarySeries();
}

export async function deleteSeriesFromLibrary(seriesId: string | number, title?: string) {
    if (!await confirmToast(lt("deleteSeriesConfirm", { title: title || currentOpenedSeriesState.value?.title || lt("untitled") }), lt("deleteSeries"), lt("cancel"))) return;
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
