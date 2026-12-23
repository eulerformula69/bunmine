import { currentOpenedEpisodesState } from "./library-state.js";

export function miningScope(prefix: "recommendations" | "simulation") {
    const input = (suffix: string) => document.getElementById(prefix + suffix) as HTMLInputElement;
    const from = input("From"), length = input("Length"), frequency = input("Frequency");
    function selection() {
        const episodes = currentOpenedEpisodesState.value.filter(ep => !ep.isIgnored);
        from.max = String(Math.max(1, episodes.length));
        if (![from, length, frequency].every(el => el.reportValidity())) return null;
        const start = from.valueAsNumber - 1;
        const count = length.valueAsNumber;
        const episodeIds = start || count
            ? episodes.slice(start, count ? start + count : undefined).map(ep => ep.id)
            : undefined;
        if (episodeIds && !episodeIds.length) return null;
        return { episodeIds, minFrequency: frequency.valueAsNumber };
    }
    function reset() {
        from.removeAttribute("max");
        from.value = frequency.value = "1";
        length.value = "0";
    }
    return { from, length, frequency, selection, reset };
}
