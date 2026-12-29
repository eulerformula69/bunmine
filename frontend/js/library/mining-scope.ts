import { eligibleEpisodes, episodeScopeText, fillEpisodeSelect, selectedEpisodeIds } from "./episode-range.js";

export function miningScope(prefix: "recommendations" | "simulation") {
    const input = (suffix: string) => document.getElementById(prefix + suffix) as HTMLInputElement;
    const from = document.getElementById(prefix + "From") as HTMLSelectElement;
    const length = input("Length"), frequency = input("Frequency");
    let signature = "";
    function selection(validate = true) {
        const items = eligibleEpisodes();
        const key = JSON.stringify(items.map(item => [item.id, item.episodeNumber, item.seasonNumber, item.title]));
        if (key !== signature) {
            fillEpisodeSelect(from, items);
            signature = key;
        }
        const start = items.findIndex(item => String(item.id) === from.value);
        length.max = String(Math.max(0, items.length - start));
        if (start < 0 || (validate && ![from, length, frequency].every(el => el.reportValidity()))) return null;
        const episodeIds = selectedEpisodeIds(from.value, length.valueAsNumber, items);
        return episodeIds ? { episodeIds, minFrequency: frequency.valueAsNumber } : null;
    }
    function reset() {
        fillEpisodeSelect(from, eligibleEpisodes());
        from.selectedIndex = 0;
        frequency.value = "1";
        length.value = "0";
        signature = "";
    }
    function describe() {
        return episodeScopeText(selection(false)?.episodeIds ?? []);
    }
    return { from, length, frequency, selection, reset, describe };
}

export type MiningFilters = {minFrequency: number; maxUnknown: number; minScore: number; minQ: number};
export type MiningForecastStart = {episodeIds: number[]; filters: MiningFilters; revision: string};

export function readMiningFilters(prefix: "recommendations" | "simulation"): MiningFilters | null {
    const number = (suffix: string) => {
        const input = document.getElementById(prefix + suffix) as HTMLInputElement | HTMLSelectElement | null;
        return input?.value.trim() ? Number(input.value) : NaN;
    };
    const minFrequency = number("Frequency"), maxUnknown = number("MaxUnknown");
    const minScore = number("MinScore"), minQ = number("MinQ");
    if (!Number.isSafeInteger(minFrequency) || minFrequency < 1 || ![1, 2, 3, 5].includes(maxUnknown) ||
        [minScore, minQ].some(value => !Number.isFinite(value) || value < 0 || value > 100)) return null;
    return {minFrequency, maxUnknown, minScore, minQ};
}
