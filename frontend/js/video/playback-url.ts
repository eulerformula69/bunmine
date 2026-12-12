export function libraryPlaybackPath(search: string): string | null {
    const params = new URLSearchParams(search);
    const episodeId = params.get("episodeId");
    if (!episodeId) return null;

    if (!params.has("serialID")) {
        return `/library/episodes/${encodeURIComponent(episodeId)}/playback`;
    }

    const seriesId = params.get("serialID") || "";
    const query = new URLSearchParams({ episodeId });
    const season = params.get("season");
    if (season !== null) query.set("season", season);
    return `/library/series/${encodeURIComponent(seriesId)}/playback?${query}`;
}
