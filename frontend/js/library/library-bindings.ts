import { displayTitle, titleLanguage, setTitleLanguage } from "./series-titles.js";
import { refreshLibraryTitles, renameSeries } from "./library-api.js";
import { bindSettingsModal } from "../core/settings-modal.js";
import { initializeSettings } from "../core/settings.js";
import { refreshHighlightSettings } from "../core/highlight-refresh.js";
import { coverController, subtitleController } from "./library.js";
import { LibraryBulkModel } from "./library-bulk-model.js";
import { logger } from "../core/logger.js";
import { addAnimeBtn,bulkSubtitleList,bulkSubtitleModal,bulkSubtitleSearchBtn,bulkSubtitleSearchInput,bulkSubtitleSets,cancelBulkSubtitleDownloadBtn,changeSeriesCoverBtn,closeBulkSubtitleModalBtn,closeCoverModalBtn,closeSeriesPanelBtn,closeSubtitleModalBtn,confirmBulkSubtitleDownloadBtn,coverModal,coverSearchBtn,coverSearchInput,deleteSeriesBtn,downloadMissingSubtitlesBtn,libraryFilters,librarySortSelect,librarySearchInput,librarySummary,relinkSeriesFilesBtn,scanLibraryBtn,seriesTabs,subtitleModal,subtitleSearchBtn,subtitleSearchInput } from "./library-dom.js";

import { lt } from "./library-i18n.js";

import { addAnimeFromPath,applyLibraryLanguage,closeSeriesView,deleteSeriesFromLibrary,filterState,loadLibrarySeries,openSeries,openSeriesFromHash,relinkCurrentSeriesFiles,renderCatalog,saveLibraryViewState,setLibrarySort,showError,startAndPollLibraryJob } from "./library.js";

import { LibrarySeriesFilter,LibrarySeriesSort } from "./library-types.js";

import { currentBulkSubtitlePlanState,currentOpenedSeriesState } from "./library-state.js";

import { applyBulkSubtitleSet,analyzeMissingSubtitlesForCurrentSeries,closeBulkSubtitleModal,downloadSelectedBulkSubtitles,prepareMissingSubtitlesForCurrentSeries } from "./library-bulk-workflow.js";

import { renderBulkSubtitlePlan,updateBulkSubtitleConfirmState } from "./bulk-subtitle-view.js";

import { bindVocabularyPreparation } from "./vocabulary-preparation-controller.js";
import { bindVocabularySync } from "./vocabulary-sync.js";
import { bindVocabularyReportController } from "./vocabulary-report-controller.js";
import { bindMiningRecommendations } from "./mining-recommendations-controller.js";
import { bindVocabularySimulation } from "./vocabulary-simulation-controller.js";

const lan = document.documentElement.hasAttribute("data-lan");

scanLibraryBtn.addEventListener("click", async () => {
    scanLibraryBtn.disabled = true;
    scanLibraryBtn.textContent = lt("scanning");
    try {
        await startAndPollLibraryJob("/library/scan", { method: "POST" }, lt("scanFailed"), ({ processed, total }) => {
            scanLibraryBtn.textContent = total !== null ? `${lt("scanning")} (${processed} / ${total})` : lt("scanning");
        });
        await loadLibrarySeries();
        if (currentOpenedSeriesState.value) await openSeries(currentOpenedSeriesState.value.id, false);
    } catch (error) { showError(error); }
    finally { scanLibraryBtn.disabled = false; scanLibraryBtn.textContent = lt("scanLibrary"); }
});

addAnimeBtn.addEventListener("click", () => addAnimeFromPath().catch(showError));

closeSeriesPanelBtn.addEventListener("click", () => closeSeriesView());

librarySearchInput.addEventListener("input", () => { filterState.query = librarySearchInput.value; renderCatalog(); });

libraryFilters.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!button) return;
    if (button.dataset.filter) filterState.filter = button.dataset.filter as LibrarySeriesFilter;
    saveLibraryViewState();
    renderCatalog();
});

librarySortSelect.addEventListener("change", () => {
    setLibrarySort(librarySortSelect.value as LibrarySeriesSort);
});

const titleSelect = document.querySelector<HTMLSelectElement>("#seriesTitleLanguage");
if (titleSelect) {
    titleSelect.value = titleLanguage();
    titleSelect.addEventListener("change", async () => {
        setTitleLanguage(titleSelect.value);
        renderCatalog();
        if (lan || titleSelect.value === "original") return;
        try {
            const { response, data } = await refreshLibraryTitles();
            if (data.updated) await loadLibrarySeries();
            if (!response.ok || data.failed) showError(lt("titlesLoadFailed"));
        } catch {
            showError(lt("titlesLoadFailed"));
        }
    });
}

const toolNavigation = document.querySelector<HTMLElement>(".tools-navigation");
let selectedTool = "coverage";
try {
    const saved = localStorage.getItem("bunmine.library.selectedTool");
    if (saved === "coverage" || saved === "preparation" || saved === "recommendations" || saved === "simulation") selectedTool = saved;
    else if (saved) selectedTool = "catalog";
} catch { /* Storage is optional. */ }
function selectTool(tool: string, notify = true) {
    selectedTool = tool;
    document.querySelectorAll<HTMLButtonElement>(".tools-navigation [data-tool]").forEach(button => {
        button.setAttribute("aria-pressed", String(button.dataset.tool === tool));
    });
    document.querySelectorAll<HTMLElement>("[data-tool-panel]").forEach(panel => {
        panel.classList.toggle("hidden", panel.dataset.toolPanel !== tool);
    });
    try { localStorage.setItem("bunmine.library.selectedTool", tool); } catch { /* Storage is optional. */ }
    if (notify) {
        const eventName =
            tool === "coverage" ? "coverage-tools-opened"
            : tool === "preparation" ? "preparation-tools-opened"
            : tool === "recommendations" ? "recommendations-tools-opened"
            : tool === "simulation" ? "simulation-tools-opened"
            : "other-tool-opened";
        document.dispatchEvent(new Event(eventName));
    }
}
toolNavigation?.addEventListener("click", event => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-tool]");
    if (button?.dataset.tool) selectTool(button.dataset.tool);
});
selectTool(selectedTool, false);

function selectSeriesTab(button: HTMLButtonElement) {
    seriesTabs.querySelectorAll("button").forEach((item) => {
        const selected = item === button;
        item.classList.toggle("active", selected);
        item.setAttribute("aria-selected", String(selected));
        item.tabIndex = selected ? 0 : -1;
    });

    document.querySelectorAll(".tab-panel").forEach((panel) => {
        panel.classList.toggle("hidden", panel.id !== `${button.dataset.tab}Tab`);
    });
    if (button.dataset.tab === "tools") selectTool(selectedTool);
}

seriesTabs.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button[data-tab]");
    if (button) selectSeriesTab(button);
});

seriesTabs.addEventListener("keydown", (event) => {
    const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(event.key)) return;
    const buttons = Array.from(seriesTabs.querySelectorAll<HTMLButtonElement>("button[data-tab]"));
    const current = buttons.indexOf(event.target as HTMLButtonElement);
    if (current < 0) return;
    event.preventDefault();
    const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
        : (current + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
    selectSeriesTab(buttons[next]);
    buttons[next].focus();
});

const renameButton = document.querySelector<HTMLButtonElement>("#renameSeriesBtn");
renameButton?.addEventListener("click", async () => {
    const series = currentOpenedSeriesState.value;
    if (!series || lan) return;
    const current = displayTitle(series);
    const title = window.prompt(lt("renameSeries"), current)?.trim();
    if (!title || title === current) return;
    renameButton.disabled = true;
    try {
        const { response } = await renameSeries(series.id, title);
        if (!response.ok) return showError(lt("renameFailed"));
        await loadLibrarySeries();
        if (currentOpenedSeriesState.value?.id === series.id) await openSeries(series.id, false);
    } catch (error) {
        showError(error);
    } finally {
        renameButton.disabled = false;
    }
});

changeSeriesCoverBtn.addEventListener("click", () => { if (currentOpenedSeriesState.value) coverController.open(currentOpenedSeriesState.value); });

relinkSeriesFilesBtn.addEventListener("click", () => relinkCurrentSeriesFiles().catch(showError));

downloadMissingSubtitlesBtn.addEventListener("click", () => prepareMissingSubtitlesForCurrentSeries());

deleteSeriesBtn.addEventListener("click", () => { if (currentOpenedSeriesState.value) deleteSeriesFromLibrary(currentOpenedSeriesState.value.id, currentOpenedSeriesState.value.title).catch(showError); });

closeCoverModalBtn.addEventListener("click", coverController.close);

coverSearchBtn.addEventListener("click", coverController.search);

coverSearchInput.addEventListener("keydown", (event) => { if (event.key === "Enter") coverController.search(); });

closeSubtitleModalBtn.addEventListener("click", subtitleController.close);

subtitleSearchBtn.addEventListener("click", subtitleController.search);

subtitleSearchInput.addEventListener("keydown", (event) => { if (event.key === "Enter") subtitleController.search(); });

closeBulkSubtitleModalBtn.addEventListener("click", closeBulkSubtitleModal);

cancelBulkSubtitleDownloadBtn.addEventListener("click", closeBulkSubtitleModal);

confirmBulkSubtitleDownloadBtn.addEventListener("click", downloadSelectedBulkSubtitles);

bulkSubtitleSearchBtn.addEventListener("click", analyzeMissingSubtitlesForCurrentSeries);

bulkSubtitleSearchInput.addEventListener("keydown", (event) => { if (event.key === "Enter") analyzeMissingSubtitlesForCurrentSeries(); });

bulkSubtitleSets.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>(".bulk-subtitle-set-btn");
    if (button && !button.disabled && button.dataset.releaseKey) applyBulkSubtitleSet(button.dataset.releaseKey);
});

bulkSubtitleList.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement;
    if (target.classList.contains("bulk-subtitle-checkbox")) return updateBulkSubtitleConfirmState();
    if (!target.classList.contains("bulk-subtitle-select")) return;
    const item = (currentBulkSubtitlePlanState.value?.items || []).find((value) => String(value.episodeId) === String(target.dataset.episodeId));
    if (!item) return;
    const candidate = (item.candidates || []).find((value) => LibraryBulkModel.candidateKey(value) === target.value);
    item.selected = candidate || null;
    item.status = candidate ? "ready" : item.candidates?.length ? "needs-review" : "skipped";
    item.message = candidate ? lt("selectedManually") : lt("noSubtitleSelected");
    renderBulkSubtitlePlan(currentBulkSubtitlePlanState.value);
});

for (const [modal, close] of [[coverModal, coverController.close], [subtitleModal, subtitleController.close], [bulkSubtitleModal, closeBulkSubtitleModal]] as const) {
    modal.addEventListener("click", (event) => { if (event.target === modal) close(); });
}

document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    coverController.close(); subtitleController.close(); closeBulkSubtitleModal();
});

window.addEventListener("popstate", openSeriesFromHash);

document.querySelectorAll<HTMLElement>("#settingsModal [data-player-only]").forEach(element => { element.hidden = true; });
bindSettingsModal();
initializeSettings({ onLanguageChanged: language => {
    applyLibraryLanguage(language);
    renderCatalog();
} }, { waitForLoad: false });
document.getElementById("refreshAnkiHighlighterBtn")?.addEventListener("click", () => { void refreshHighlightSettings(); });

if (!lan) {
    bindVocabularyReportController();
    bindVocabularyPreparation();
    bindVocabularySync();
    bindMiningRecommendations();
    bindVocabularySimulation();
}

loadLibrarySeries().catch((error) => { logger.error(error); librarySummary.textContent = error.message; });
