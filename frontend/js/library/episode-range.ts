import { lt } from "./library-i18n.js";
import { currentOpenedEpisodesState } from "./library-state.js";
import type { LibraryEpisodeView } from "./library-types.js";
import type { Scope } from "./vocabulary-preparation-model.js";

export function eligibleEpisodes(): LibraryEpisodeView[] {
    return currentOpenedEpisodesState.value.filter(episode => !episode.isIgnored);
}

function episodeLabel(episode: LibraryEpisodeView, multipleSeasons: boolean) {
    if (episode.episodeNumber == null) return episode.title || lt("episodeRangeUntitled");
    const number = multipleSeasons ? (episode.seasonNumber ?? 1) + "×" + episode.episodeNumber : episode.episodeNumber;
    const label = lt("episodeLabel", { number });
    const title = episode.title?.trim();
    const generated = title?.match(/^(?:(?:episode|эпизод|серия)\s+(\d+)|第\s*(\d+)\s*話)$/i);
    return title && title !== label && (!generated || Number(generated[1] ?? generated[2]) !== episode.episodeNumber)
        ? label + " · " + title : label;
}

export function fillEpisodeSelect(select: HTMLSelectElement, items: LibraryEpisodeView[], fallback?: string) {
    const old = select.value;
    const multipleSeasons = new Set(eligibleEpisodes().map(item => item.seasonNumber ?? 1)).size > 1;
    const options = items.map(item => new window.Option(episodeLabel(item, multipleSeasons), String(item.id)));
    select.replaceChildren(...(fallback === undefined ? options : [new window.Option(fallback, ""), ...options]));
    if (options.some(option => option.value === old)) select.value = old;
    select.disabled = !items.length;
}

export function selectedEpisodeIds(start: string, count: number, items = eligibleEpisodes()) {
    const first = items.findIndex(item => String(item.id) === start);
    if (first < 0 || !Number.isSafeInteger(count) || count < 0 || count > items.length - first) return null;
    return items.slice(first, count ? first + count : undefined).map(item => item.id);
}

export function scopePayload(scope: Scope) {
    return scope.episodeIds ? { episodeIds: scope.episodeIds } : { start: scope.start, count: scope.count };
}

export function scopeQuery(scope: Scope) {
    const params = new URLSearchParams();
    if (scope.episodeIds) for (const id of scope.episodeIds) params.append("episodeIds", String(id));
    else {
        params.set("start", String(scope.start));
        params.set("count", String(scope.count));
    }
    return params.toString();
}

export function scopeKey(scope: Scope) {
    return scope.episodeIds ? "ids." + scope.episodeIds.join(".") : scope.start + "." + scope.count;
}

export function episodeScopeText(ids: number[], analyzed?: number, subtitles?: number) {
    if (!ids.length) return lt("episodeRangeEmpty");
    const lookup = new Map(eligibleEpisodes().map(episode => [episode.id, episode]));
    const multipleSeasons = new Set([...lookup.values()].map(item => item.seasonNumber ?? 1)).size > 1;
    const labels = ids.map(id => {
        const episode = lookup.get(id);
        return episode ? episodeLabel(episode, multipleSeasons) : lt("episodeRangeMissing", { id });
    });
    const range = labels.length <= 3 ? labels.join(", ") : labels[0] + " … " + labels[labels.length - 1];
    let text = lt("episodeRangeSummary", { range, count: ids.length });
    if (typeof analyzed === "number") text += " · " + lt("episodeRangeAnalyzed", { count: analyzed, total: ids.length });
    else if (typeof subtitles === "number") text += " · " + lt("episodeRangeTracks", { count: subtitles, total: ids.length });
    return text;
}
