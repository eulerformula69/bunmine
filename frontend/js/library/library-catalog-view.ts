import { displayTitle } from "./series-titles.js";
import { el } from "../core/elements.js";
import { TranslationKey } from "../core/i18n.js";
import { lt } from "./library-i18n.js";
import { LibrarySeriesFilter, LibrarySeriesSort, LibrarySeriesView } from "./library-types.js";
import { LibraryPresentation } from "./library-presentation.js";
import { filterState, orderedSeriesIds, saveLibraryViewState } from "./library-catalog-state.js";
import { librarySeriesState } from "./library-state.js";
import { catalogEmpty, catalogResultSummary, libraryFilters, librarySortSelect, seriesGrid } from "./library-dom.js";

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

const batchSize = 48;
let observer: IntersectionObserver | undefined;
let previousView = "";

export function renderCatalogView(renderSeriesCard: (item: LibrarySeriesView) => HTMLElement, minimum = 0) {
    observer?.disconnect();
    const view = JSON.stringify([filterState.filter, filterState.sort, filterState.query]);
    const initial = Math.max(batchSize, minimum, view === previousView ? seriesGrid.childElementCount : 0);
    previousView = view;
    const more = document.getElementById("loadMoreSeries") as HTMLButtonElement;
    seriesGrid.replaceChildren();
    const visible = LibraryPresentation.filterAndSort([...librarySeriesState.value], filterState);
    function cardAt(index: number) {
        const item = visible[index];
        const card = renderSeriesCard({ ...item, title: displayTitle(item) });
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
                renderCatalogView(renderSeriesCard, index + step + 1);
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
    }

    let count = 0;
    function appendBatch(limit: number, focus = false) {
        const first = count;
        const fragment = document.createDocumentFragment();
        while (count < Math.min(limit, visible.length)) fragment.append(cardAt(count++));
        seriesGrid.append(fragment);
        more.hidden = count >= visible.length;
        if (more.hidden) observer?.disconnect();
        if (focus) seriesGrid.querySelectorAll<HTMLElement>("[data-series-id]")[first]?.focus();
    }
    more.onclick = () => appendBatch(count + batchSize, true);
    appendBatch(initial);
    if (!more.hidden && typeof IntersectionObserver !== "undefined") {
        observer = new IntersectionObserver((entries, current) => {
            if (current === observer && entries.some(entry => entry.isIntersecting)) {
                appendBatch(count + batchSize);
            }
        }, {rootMargin: "600px"});
        observer.observe(more);
    } else {
        observer = undefined;
    }
    catalogEmpty.classList.toggle("hidden", visible.length > 0);
    catalogResultSummary.textContent = lt("showingSeries", { count: visible.length, total: librarySeriesState.value.length });
    renderFilters();
}
