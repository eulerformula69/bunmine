import type { LibrarySeriesView } from "./library-types.js";

const key = "bunmine.library.titleLanguage";
let language = "original";
try {
    language = localStorage.getItem(key) || language;
} catch { /* Storage may be disabled. */ }

export function titleLanguage() {
    return language;
}

export function setTitleLanguage(value: string) {
    language = value;
    try {
        localStorage.setItem(key, value);
    } catch { /* Keep the current selection in memory. */ }
}

export function displayTitle(series: LibrarySeriesView) {
    if (series.manualTitle) return series.title;
    if (language === "ja") return series.nativeTitle || series.title;
    if (language === "en") return series.englishTitle || series.title;
    if (language === "romaji") return series.romajiTitle || series.title;
    return series.title;
}
