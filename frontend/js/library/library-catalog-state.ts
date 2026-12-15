import { LibraryFilterState, LibrarySeriesFilter, LibrarySeriesSort } from "./library-types.js";
import { LibraryPresentation } from "./library-presentation.js";
import { librarySeriesState } from "./library-state.js";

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

export function orderedSeriesIds() {
    const visibleIds = LibraryPresentation.filterAndSort(
        librarySeriesState.value, { ...filterState, filter: "all", query: "" },
    ).map((item) => item.id);
    return [...new Set([...(filterState.fixedOrder ?? []), ...visibleIds])];
}
