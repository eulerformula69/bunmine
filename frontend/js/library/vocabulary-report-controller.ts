import { renderHistory, type Observation } from "./coverage-history.js";
import { lt } from "./library-i18n.js";
import { apiJson } from "../core/api.js";
import { libraryStartJob } from "./library-api.js";
import { pollLibraryJob } from "./job-polling.js";

import { LibraryJobData } from "./library-types.js";
import { currentOpenedEpisodesState, currentOpenedSeriesState } from "./library-state.js";
import { LibraryPresentation } from "./library-presentation.js";
import { formatVocabularyTimestamp } from "./vocabulary-sync.js";

export type CoverageExclusionReason = "noJapaneseText" | "incompleteAnalysis" | "noEligibleUnits";
export type CoverageExclusionReasons = Record<CoverageExclusionReason, number>;
type CoverageTotals = { known: number; total: number; excluded: number; excludedReasons: CoverageExclusionReasons; bins: number[] };
const percent = (n: number, d: number) => d ? (100 * n / d).toFixed(1) + "%" : "—";
const lines = (totals: CoverageTotals) => totals.bins.reduce((sum, bin) => sum + bin, 0);
const levels = ["coverageEasy", "coverageComfortable", "coverageModerate",
    "coverageAttention", "coverageHard", "coverageVeryHard"] as const;

function lexicalRank(totals?: CoverageTotals): number | undefined {
    if (!totals?.total || !lines(totals)) return undefined;
    const rank = [[98, 90], [95, 80], [90, 70], [80, 50], [65, 25]].findIndex(([w, c]) =>
        totals.known / totals.total * 100 >= w && totals.bins[0] / lines(totals) * 100 >= c);
    return rank < 0 ? levels.length - 1 : rank;
}

type CoverageSummary = {
    total: CoverageTotals;
    episodes: Map<number, CoverageTotals & { title: string }>;
    unique: Map<string, { known: number; unknown: number }>;
};

type CoverageSource = {
    episodeId: number;
    trackId: number | null;
    filename: string | null;
    analysisStatus: "analyzed" | "no_text" | "no_tokens";
};
type CoverageMeta = {
    history?: Observation[] | null;
    subtitleEpisodeCount?: number;
    episodeCount?: number;
    sourceTracks?: CoverageSource[];
    analyzedEpisodeCount?: number;
    snapshotUpdatedAt?: string | null;
};
type CoveragePayload = CoverageMeta & {
    revision?: string;
    total: CoverageTotals;
    episodes: [number, CoverageTotals & { title: string }][];
    unique: [string, { known: number; unknown: number }][];
};
type CoverageFreshness = "current" | "checking" | "unverified" | "unavailable";

function showCoverageFreshness(output: HTMLElement, state: CoverageFreshness, snapshot?: string | null) {
    const note = output.querySelector<HTMLElement>(".coverage-freshness");
    const dateNote = output.querySelector<HTMLElement>(".coverage-snapshot");
    if (note) {
        note.dataset.state = state;
        note.hidden = state === "current";
        note.textContent = state === "checking" ? lt("coverageCheckingSaved")
            : state === "unverified" ? lt("coverageSavedUnverified")
            : state === "unavailable" ? lt("coverageSourceUnavailable") : "";
    }
    if (dateNote && snapshot !== undefined) {
        const date = formatVocabularyTimestamp(snapshot);
        dateNote.hidden = false;
        dateNote.textContent = date ? lt("coverageSnapshotDate", {date}) : lt("coverageSnapshotUnknown");
    }
}

function render(output: HTMLElement, { total, episodes, unique }: CoverageSummary, meta: CoverageMeta, freshness: CoverageFreshness = "current") {
    const episodeDetailsOpen = output.querySelector<HTMLDetailsElement>(".coverage-episode-details")?.open ?? true;
    output.replaceChildren();
    const count = lines(total);
    const seriesInfo = currentOpenedSeriesState.value;
    const primary = seriesInfo && LibraryPresentation.primaryAction(seriesInfo, currentOpenedEpisodesState.value);
    const opened = currentOpenedEpisodesState.value;
    const eligible = opened.filter(episode => !episode.isIgnored);
    const sourceByEpisode = new Map((meta.sourceTracks ?? []).map(source => [source.episodeId, source]));
    const multipleSeasons = new Set(eligible.map(episode => episode.seasonNumber ?? 1)).size > 1;
    const rows = opened.length ? eligible.map(episode => {
        const totals = episode.hasSubtitle === false ? undefined : episodes.get(episode.id);
        const number = episode.episodeNumber == null ? undefined
            : multipleSeasons ? `${episode.seasonNumber ?? 1}×${episode.episodeNumber}` : episode.episodeNumber;
        const numbered = number == null ? "" : lt("episodeLabel", { number });
        const title = episode.title || totals?.title;
        const generatedNumber = title?.trim().match(/^(?:(?:episode|эпизод|серия)\s+(\d+)|第\s*(\d+)\s*話)$/i);
        const duplicate = generatedNumber && Number(generatedNumber[1] ?? generatedNumber[2]) === episode.episodeNumber;
        const label = numbered && title && numbered !== title && !duplicate ? numbered + " · " + title : numbered || title || "—";
        return { id: episode.id, number, label, totals, rank: lexicalRank(totals), hasSubtitle: episode.hasSubtitle,
            playbackTrack: episode.subtitleFileId, source: sourceByEpisode.get(episode.id) };
    }) : [...episodes].map(([id, totals]) => ({
        id, number: undefined, label: totals.title, totals, rank: lexicalRank(totals),
        hasSubtitle: undefined, playbackTrack: undefined, source: sourceByEpisode.get(id),
    }));
    const target = primary && primary.kind !== "open" ? rows.find(row => row.id === primary.episodeId) : undefined;
    const difficulty = (rank?: number) => rank === undefined ? lt("coverageNoRating") : lt(levels[rank]);
    const difficultyTone = (rank?: number) => rank === undefined ? "coverage-muted" : "coverage-comfort-" + rank;
    const el = (tag: string, cls: string, text = "") => {
        const node = document.createElement(tag); node.className = cls; node.textContent = text; return node;
    };
    const section = (label: string) => {
        const node = el("section","coverage-section"); node.append(el("h3","",label)); output.append(node); return node;
    };
    const rank = lexicalRank(total);
    const rating = section(lt("coverageTitleDifficulty"));
    rating.append(el("h4", difficultyTone(rank), difficulty(rank)));
    const scale = el("div", "coverage-scale");
    for (let i = 0; i < levels.length; i++) {
        scale.append(el("span", rank !== undefined && i < levels.length - rank
            ? "coverage-scale-active " + difficultyTone(rank) : ""));
    }
    rating.append(scale);
    const rated = opened.length ? rows.filter(row => row.rank !== undefined).length
        : (meta.analyzedEpisodeCount ?? rows.filter(row => row.rank !== undefined).length);
    const freshnessNote = el("p", "coverage-heading-meta coverage-freshness");
    const snapshotNote = el("p", "coverage-heading-meta coverage-snapshot");
    snapshotNote.hidden = true;
    rating.append(el("p", "coverage-heading-meta", lt("coverageRatedEpisodes", { rated, total: opened.length
        ? rows.length : (meta.episodeCount ?? rows.length) })), freshnessNote, snapshotNote);
    showCoverageFreshness(output, freshness, meta.snapshotUpdatedAt);
    const table = document.createElement("table");
    const tableRow = (cells: string[], header = false) => {
        const tr = table.insertRow();
        for (const value of cells) {
            const cell = document.createElement(header ? "th" : "td");
            if (header) cell.setAttribute("scope", "col");
            cell.textContent = value;
            tr.append(cell);
        }
        return tr;
    };
    tableRow([lt("coverageEpisodeList"), lt("coverageComfort"), lt("coverageTokens"), "i+0", "i+1"], true);
    for (const episode of rows) {
        const totals = episode.totals;
        const row = tableRow([episode.label, difficulty(episode.rank),
            totals ? percent(totals.known, totals.total) : "—",
            totals ? percent(totals.bins[0], lines(totals)) : "—",
            totals ? percent(totals.bins[1], lines(totals)) : "—"]);
        row.dataset.episodeId = String(episode.id);
        if (episode.rank !== undefined) row.dataset.coverageRank = String(episode.rank);
        else row.cells[1].title = lt("coverageNoEpisodeRating");
        row.cells[1].className = difficultyTone(episode.rank);
        const {source, playbackTrack} = episode;
        if (episode.rank === undefined) {
            const missing = source?.analysisStatus === "no_tokens" ? lt("coverageAnalysisNoTokens")
                : source?.analysisStatus === "no_text" || episode.hasSubtitle === false ? lt("coverageAnalysisNoText") : "";
            if (missing) row.cells[1].append(el("span", "coverage-episode-note", missing));
        }
        if (episode === target) {
            row.setAttribute("aria-current", "true");
            row.cells[0].append(" · " + lt("coveragePlaybackEpisode"));
        }
        if (source?.trackId != null && typeof playbackTrack === "number" && source.trackId !== playbackTrack && source.filename) {
            const note = el("span", "coverage-episode-note", lt("coverageAnalysisAlternate", {file: source.filename}));
            const openFiles = document.createElement("button");
            openFiles.className = "coverage-files-link";
            openFiles.type = "button";
            openFiles.textContent = lt("coverageOpenFiles");
            openFiles.addEventListener("click", () => {
                const files = document.getElementById("filesTabButton");
                files?.click();
                files?.focus();
            });
            note.append(" ", openFiles);
            row.cells[0].append(note);
        }
    }
    const details = document.createElement("details");
    details.className = "coverage-episode-details";
    details.open = episodeDetailsOpen;
    const summary = document.createElement("summary");
    const episodeHeading = lt("coverageByEpisodeDifficulty");
    summary.append(el("strong", "", episodeHeading));
    const tableRegion = el("div", "coverage-episode-table");
    tableRegion.tabIndex = 0;
    tableRegion.setAttribute("role", "region");
    tableRegion.setAttribute("aria-label", episodeHeading);
    tableRegion.append(table);
    details.append(summary, tableRegion);
    output.append(details);
    const cards = el("div", "coverage-cards"); output.append(cards);
    const card = (parent: HTMLElement, label: string, value: string, tone = "") => {
        const node = el("div", "coverage-card " + tone);
        node.append(el("span","",label),el("strong","",value)); parent.append(node);
    };
    card(cards,lt("coverageTokens"),percent(total.known,total.total),"coverage-purple");
    card(cards,lt("coverageUnique"),percent([...unique.values()].filter(x=>!x.unknown).length,unique.size),"coverage-purple");
    card(cards,"i+0",percent(total.bins[0],count),"coverage-green");
    card(cards,lt("coverageMining"),percent(total.bins[1],count),"coverage-gold");
    renderHistory(output, meta.history);
    const distribution = section(lt("coverageDistribution"));
    const bar = el("div","coverage-stack"), legend = el("div","coverage-legend");
    const groups = [total.bins[0],total.bins[1],total.bins[2],total.bins.slice(3).reduce((a,b)=>a+b,0)];
    groups.forEach((n,i)=>{
        const label = "i+"+i+(i===3?"+":"")+" · "+percent(n,count)+" ("+n+")";
        const segment = el("span","coverage-segment coverage-tone-"+i);
        segment.style.flexGrow=String(n); segment.title=label; if(n) bar.append(segment);
        const item=el("span","coverage-legend-item"); item.append(el("i","coverage-tone-"+i),document.createTextNode(label)); legend.append(item);
    });
    distribution.append(bar,legend);
    const rec = section(lt("coverageRecommendation"));
    if (rank !== undefined) rec.append(el("p", "", lt((["coverageAdviceVeryEasy","coverageAdviceEasy","coverageAdviceMedium","coverageAdviceAttention","coverageAdviceHard","coverageAdviceVeryHard"] as const)[rank])));
    const mining=total.bins[1]/Math.max(1,count);
    rec.append(el("span","coverage-muted",lt("coverageMining")),el("h4","coverage-green",String(total.bins[1])+" · "+percent(total.bins[1],count)));
    if(count) rec.append(el("p","",lt(mining>=.2?"coverageMiningHigh":mining>=.1?"coverageMiningMedium":"coverageMiningLow")));
    const pair=el("div","coverage-cards");
    card(pair,lt("coverageAtMostOne"),percent(total.bins[0]+total.bins[1],count));
    card(pair,lt("coverageTwoPlus"),percent(count-total.bins[0]-total.bins[1],count)); rec.append(pair);
    const jitenNote = el("div", "coverage-jiten-note");
    const jitenStatus = el("p", "coverage-muted", lt("coverageJitenLoading"));
    jitenNote.append(el("h4", "", "Jiten"), jitenStatus);
    rec.append(jitenNote);
    const jitenTitle = currentOpenedSeriesState.value?.title;
    if (jitenTitle) void apiJson<{ status?: string; difficulty?: number | string; uniqueWords?: number; speechSpeed?: number }>(`/library/jiten?title=${encodeURIComponent(jitenTitle)}`).then(({data}) => {
        if (data.status !== "ok") { jitenStatus.textContent = lt(data.status === "not_found" ? "coverageJitenNotFound" : "coverageJitenUnavailable"); return; }
        jitenStatus.textContent = lt("coverageJitenNote");
        const stats = el("div", "coverage-cards");
        const difficulty = typeof data.difficulty === "number" ? data.difficulty.toFixed(1) : data.difficulty;
        card(stats, lt("coverageJitenDifficulty"), difficulty ?? "—");
        if (typeof data.uniqueWords === "number") card(stats, lt("coverageJitenWords"), data.uniqueWords.toLocaleString());
        if (typeof data.speechSpeed === "number") card(stats, lt("coverageJitenSpeed"), data.speechSpeed.toFixed(0));
        jitenNote.append(stats);
    }).catch(() => { jitenStatus.textContent = lt("coverageJitenUnavailable"); });
    else jitenStatus.textContent = lt("coverageJitenNotFound");
    const chart=section(lt("coverageByEpisode"));
    const ns="http://www.w3.org/2000/svg";
    const svg=document.createElementNS(ns,"svg"); svg.setAttribute("viewBox","0 0 800 260"); svg.setAttribute("role","img"); svg.setAttribute("aria-label",lt("coverageByEpisode"));
    const draw=(tag:string,attrs:Record<string,string>,label="")=>{const node=document.createElementNS(ns,tag); for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v); node.textContent=label; svg.append(node);return node;};
    const x=(i:number)=>48+ i*730/Math.max(1,rows.length-1);
    const y=(v:number)=>220-v*2;
    for(const v of [0,25,50,75,100]){draw("line",{x1:"48",x2:"778",y1:String(y(v)),y2:String(y(v)),stroke:"currentColor",opacity:".12"});draw("text",{x:"40",y:String(y(v)+4),"text-anchor":"end",fill:"currentColor","font-size":"11",opacity:".7"},v+"%");}
    const series = [
        { color: "#b4a1ef", value: (t: CoverageTotals) => t.known / t.total * 100 },
        { color: "#76c8a4", value: (t: CoverageTotals) => t.bins[0] / lines(t) * 100 },
    ];
    for (const item of series) {
        let path = "", connected = false;
        rows.forEach((row, i) => {
            if (row.rank === undefined || !row.totals) { connected = false; return; }
            const value = item.value(row.totals);
            path += (connected ? " L" : " M") + x(i) + " " + y(value);
            connected = true;
            const dot = draw("circle", {
                cx: String(x(i)), cy: String(y(value)), r: "3.5",
                fill: item.color, "data-episode-id": String(row.id),
            });
            const title = document.createElementNS(ns, "title");
            title.textContent = row.label + " · " + value.toFixed(1) + "%";
            dot.append(title);
        });
        draw("path", { d: path, fill: "none", stroke: item.color, "stroke-width": "2.5" });
    }
    rows.forEach((row, i) => {
        if (row.number != null && (i === 0 || i === rows.length - 1 || i % Math.max(1, Math.ceil(rows.length / 12)) === 0)) {
            draw("text", { x: String(x(i)), y: "242", "text-anchor": "middle", fill: "currentColor", "font-size": "11" }, String(row.number));
        }
    });
    const chartLegend=el("div","coverage-legend");chartLegend.append(el("span","coverage-purple",lt("coverageTokens")),el("span","coverage-green","i+0"));chart.append(chartLegend,svg);
    const excludedReasons = total.excludedReasons;
    const exclusionBreakdown = excludedReasons && total.excluded > 0
        ? ` (${lt("coverageExcludedNoJapanese")}: ${excludedReasons.noJapaneseText}, ${lt("coverageExcludedIncomplete")}: ${excludedReasons.incompleteAnalysis}, ${lt("coverageExcludedNoEligible")}: ${excludedReasons.noEligibleUnits})`
        : "";
    output.append(el("p","coverage-muted",lt("coverageEpisodes")+": "+(meta.subtitleEpisodeCount??"—")+" / "+(meta.episodeCount??"—")+" · "+lt("coverageAnalyzed")+": "+count+" · "+lt("coverageExcluded")+": "+total.excluded+exclusionBreakdown));
            const heading = document.createElement("h3"); heading.textContent = lt("coverageUnknown"); output.append(heading);
            const list = document.createElement("ol");
            for (const [word, counts] of [...unique].filter(([, x]) => x.unknown).sort((a,b) => b[1].unknown - a[1].unknown).slice(0, 100)) {
                const li = document.createElement("li"); li.textContent = word + " — " + counts.unknown; list.append(li);
            }
            const unknownDetails = document.createElement("details"); const unknownSummary = document.createElement("summary"); unknownSummary.textContent = heading.textContent; heading.remove(); unknownDetails.append(unknownSummary, list); output.append(unknownDetails);

}

export function bindVocabularyReportController() {
    const output = document.getElementById("vocabularyCoverageOutput");
    let active: AbortController | undefined;
    let activeId = "";
    let renderedSeries = currentOpenedSeriesState.value;
    let renderedEpisodes = currentOpenedEpisodesState.value;
    const coverageVisible = () => !document.getElementById("toolsTab")?.classList.contains("hidden") &&
        !document.getElementById("tool-panel-coverage")?.classList.contains("hidden");
    const noteRendered = () => {
        renderedSeries = currentOpenedSeriesState.value;
        renderedEpisodes = currentOpenedEpisodesState.value;
    };
    const load = async (force = false) => {
        const series = currentOpenedSeriesState.value;
        if (!output) return;
        if (!series) { active?.abort(); activeId = ""; output.replaceChildren(); delete output.dataset.seriesId; return; }
        const id = String(series.id);
        if (activeId === id && active && !active.signal.aborted) return;
        activeId = id;
        active?.abort();
        const controller = new AbortController();
        active = controller;
        const signal = controller.signal;
        if (output.dataset.seriesId !== id) { output.replaceChildren(); output.dataset.seriesId = id; }
        const cacheKey = "bunmine.coverage.v2." + id;
        let saved: CoveragePayload | undefined;
        try {
            const value = JSON.parse(localStorage.getItem(cacheKey) || "null") as CoveragePayload | null;
            if (value?.total && Array.isArray(value.episodes) && Array.isArray(value.unique)) saved = value;
        } catch { /* localStorage may be unavailable */ }
        if (saved && (!output.childElementCount || renderedSeries !== series ||
            renderedEpisodes !== currentOpenedEpisodesState.value)) {
            try {
                render(output, { total: saved.total, episodes: new Map(saved.episodes), unique: new Map(saved.unique) }, saved, "checking");
                noteRendered();
            } catch { saved = undefined; output.replaceChildren(); }
        }
        if (!output.childElementCount) output.textContent = lt("preparingReport");
        else if (saved) showCoverageFreshness(output, "checking");
        try {
            const source = await apiJson<CoverageMeta & {revision?: string; lastObservation?: string; errorInfo?: { code?: string } }>(
                `/library/series/${encodeURIComponent(series.id)}/vocabulary-coverage/revision`, { signal }
            );
            if (signal.aborted) return;
            if (source.data.errorInfo?.code === "COVERAGE_SOURCE_UNAVAILABLE") {
                const total = { known: 0, total: 0, bins: [0, 0, 0, 0, 0, 0], excluded: 0,
                    excludedReasons: { noJapaneseText: 0, incompleteAnalysis: 0, noEligibleUnits: 0 } };
                try { localStorage.removeItem(cacheKey); } catch { /* optional storage */ }
                render(output, { total, episodes: new Map(), unique: new Map() }, { ...source.data,
                    episodeCount: currentOpenedEpisodesState.value.filter(item => !item.isIgnored).length }, "unavailable");
                noteRendered();
                return;
            }
            if (!source.response.ok || !source.data.revision) throw new Error(lt("reportFailed"));
            if (!force && saved && saved.revision === source.data.revision && output.childElementCount &&
                (saved.history?.[0]?.date ?? null) === (source.data.lastObservation ?? null)) {
                showCoverageFreshness(output, "current", source.data.snapshotUpdatedAt);
                if (source.data.snapshotUpdatedAt !== undefined && saved.snapshotUpdatedAt !== source.data.snapshotUpdatedAt) {
                    try { localStorage.setItem(cacheKey, JSON.stringify({...saved, snapshotUpdatedAt: source.data.snapshotUpdatedAt})); }
                    catch { /* optional storage */ }
                }
                return;
            }
            const started = await libraryStartJob(`/library/series/${encodeURIComponent(series.id)}/vocabulary-coverage`, { method: "POST" });
            const job = started.data.job as LibraryJobData["job"];
            if (!started.response.ok || !job?.id) throw new Error(lt("reportFailed"));
            const result = await pollLibraryJob(job.id, { subscription: job.subscription, failureMessage: lt("reportFailed"), signal });
            if (signal.aborted) return;
            if (!result?.total || !Array.isArray(result.episodes) || !Array.isArray(result.unique)) {
                throw new Error(result?.error || lt("reportFailed"));
            }
            const {revision, total, episodes, unique, history, episodeCount, subtitleEpisodeCount,
                sourceTracks, analyzedEpisodeCount, snapshotUpdatedAt} = result as CoveragePayload;
            const complete = {revision, total, episodes, unique, history, episodeCount, subtitleEpisodeCount,
                sourceTracks, analyzedEpisodeCount, snapshotUpdatedAt};
            try { localStorage.setItem(cacheKey, JSON.stringify(complete)); } catch { /* optional storage */ }
            render(output, {total, episodes: new Map(episodes), unique: new Map(unique)}, complete);
            noteRendered();
        } catch (error) {
            if (!signal.aborted) {
                if (saved && output.querySelector(".coverage-freshness")) showCoverageFreshness(output, "unverified");
                else output.textContent = error instanceof Error ? error.message : lt("reportFailed");
            }
        } finally { if (active === controller) active = undefined; }
    };
    document.addEventListener("coverage-series-changed", () => {
        if (String(currentOpenedSeriesState.value?.id ?? "") !== activeId) active?.abort();
        if (coverageVisible()) void load();
    });
    document.addEventListener("vocabulary-synced", () => {
        const id = String(currentOpenedSeriesState.value?.id ?? "");
        if (!coverageVisible() || output?.dataset.seriesId !== id || !output.querySelector(".coverage-freshness")) return;
        active?.abort();
        void load();
    });
    document.addEventListener("coverage-tools-opened", () => void load());
    document.getElementById("refreshVocabularyCoverageBtn")?.addEventListener("click", () => void load(true));
}