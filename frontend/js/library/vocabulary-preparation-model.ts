export type Row = { id: string; word: string; reading: string; deck: string; count: number; episodes: number[];
    firstEpisode: string; firstEpisodeId: number; firstStart: number; firstOrder: number; example: string; cardIds: number[] };
export type Report = { cached?: boolean; rows: Row[]; revision: string; episodeIds?: number[]; episodeCount: number; subtitleEpisodeCount: number; analyzedEpisodeCount?: number; incompleteCueCount?: number; stale: boolean; planStatuses?: Record<string, string>; updatedAt: string | null };
export type Scope = { start: number; count: number; episodeIds?: number[] };
export type Totals = { known: number; total: number; bins: number[] };
export type SavedPlan = { scope: Scope; selected: string[]; daily: number };

export function planProgress(plan: SavedPlan | undefined, report: Report | undefined) {
    if (!plan || !report) return {total: 0, learned: 0, remaining: 0};
    const statuses = plan.selected.map(id => report.planStatuses?.[id] || (report.rows.some(row => row.id === id) ? "new" : "unknown"));
    return {
        total: statuses.length,
        learned: statuses.filter(value => ["young", "mature", "known_basic"].includes(value)).length,
        remaining: statuses.filter(value => value === "new").length,
    };
}

export function visibleRows(report: Report | undefined, minimum: number, sort: string): Row[] {
    return (report?.rows || []).filter(row => row.count >= minimum).sort((a, b) => {
        if (sort === "episodes") return b.episodes.length - a.episodes.length || b.count - a.count;
        if (sort === "first") return a.firstOrder - b.firstOrder || a.firstStart - b.firstStart;
        return b.count - a.count || b.episodes.length - a.episodes.length;
    });
}
