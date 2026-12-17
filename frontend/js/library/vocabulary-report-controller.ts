import { lt } from "./library-i18n.js";
import { buildLexicalHighlightSpans, findLexicalMatches, learnedIndices, speakerSpans, countReason } from "../highlighter/anki-match-model.js";
import { normalizeHighlightWord, pickBetterStatus, type AnkiRuntimeWordInfo } from "../highlighter/word-status-store.js";
import { isCompleteLexicalAnalysis, type LexicalUnit } from "../japanese/lexical-unit.js";
import { apiJson } from "../core/api.js";


import { libraryStartJob } from "./library-api.js";
import { pollLibraryJob } from "./job-polling.js";

import { LibraryJobData } from "./library-types.js";

import { getApiErrorMessage } from "../core/api.js";

import { currentOpenedSeriesState } from "./library-state.js";

export function buildVocabularyReportPayload(root: ParentNode = document) {
    const statuses = Array.from(root.querySelectorAll<HTMLInputElement>('input[name="reportStatus"]:checked')).map(input => input.value);
    const selectedSheets = new Set(Array.from(root.querySelectorAll<HTMLInputElement>('input[name="reportSheet"]:checked')).map(input => input.value));
    const includeParticles = root.querySelector<HTMLInputElement>('#reportIncludeParticles')?.checked ?? false;
    const includeAuxiliaryForms = root.querySelector<HTMLInputElement>('#reportIncludeAuxiliaryForms')?.checked ?? false;
    return { statuses, includeParticles, includeAuxiliaryForms, sheets: { summary: selectedSheets.has("summary"), occurrences: selectedSheets.has("occurrences"), statistics: selectedSheets.has("statistics") } };
}

export function vocabularyReportFilename(contentDisposition: string): string {
    const utf8Name = contentDisposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
    if (utf8Name) {
        try { return decodeURIComponent(utf8Name.trim()); } catch { /* use regular filename */ }
    }
    const regularName = contentDisposition.match(/filename=(?:"([^"]+)"|([^;]+))/i);
    return (regularName?.[1] || regularName?.[2] || "vocabulary_report.xlsx").trim();
}

export async function downloadVocabularyReport(seriesId: string | number, root: ParentNode = document, signal?: AbortSignal) {
    const button = root.querySelector<HTMLButtonElement>("#confirmVocabularyReportBtn");
    const status = root.querySelector<HTMLElement>("#vocabularyReportStatus");
    if (!button || button.disabled) return;
    button.disabled = true; button.textContent = lt("preparingReport");
    if (status) status.textContent = lt("preparingReport");
    try {
        const started = await libraryStartJob(`/library/series/${encodeURIComponent(seriesId)}/vocabulary-report`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(buildVocabularyReportPayload(root)), signal });
        const startedJob = started.data.job as LibraryJobData["job"];
        if (!started.response.ok || !startedJob?.id) throw new Error(getApiErrorMessage(started.data, lt("reportFailed")));
        const jobId = startedJob.id;
        await pollLibraryJob(jobId, {failureMessage: lt("reportFailed"), interval: 500, signal});
        const response = await fetch(`/library/vocabulary-report/${encodeURIComponent(jobId)}/download`, {signal});
        if (!response.ok) throw new Error(lt("reportFailed"));
        const blob = await response.blob(); const disposition = response.headers.get("Content-Disposition") || "";
        const filename = vocabularyReportFilename(disposition);
        const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = filename; link.click(); URL.revokeObjectURL(url);
        if (status) status.textContent = lt("reportReady");
    } catch (error) {
        const message = error instanceof Error ? error.message : lt("reportFailed"); if (status) status.textContent = message; throw error;
    } finally { button.disabled = false; button.textContent = lt("prepareReport"); }
}


type CoverageCue = { episodeId: number; episode: string; sentence: string; tokens: LexicalUnit[] };
export type CoverageExclusionReason = "noJapaneseText" | "incompleteAnalysis" | "noEligibleUnits";
export type CoverageExclusionReasons = Record<CoverageExclusionReason, number>;
type CoverageTotals = { known: number; total: number; excluded: number; excludedReasons: CoverageExclusionReasons; bins: number[] };
const newExclusionReasons = (): CoverageExclusionReasons => ({ noJapaneseText: 0, incompleteAnalysis: 0, noEligibleUnits: 0 });
const newTotals = (): CoverageTotals => ({ known: 0, total: 0, excluded: 0, excludedReasons: newExclusionReasons(), bins: [0, 0, 0, 0, 0, 0] });
const percent = (n: number, d: number) => d ? (100 * n / d).toFixed(1) + "%" : "—";

const recordExclusion = (reason: CoverageExclusionReason, ...targets: CoverageTotals[]) => {
    for (const target of targets) {
        target.excluded++;
        target.excludedReasons[reason]++;
    }
};

export function diagnoseVocabularyCoverageCue(cue: CoverageCue, words: Map<string, AnkiRuntimeWordInfo>): {
    included: boolean;
    reason?: CoverageExclusionReason;
    known: number;
    unknown: number;
} {
    if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cue.sentence)) {
        return { included: false, reason: "noJapaneseText", known: 0, unknown: 0 };
    }
    if (!isCompleteLexicalAnalysis(cue.sentence, cue.tokens)) {
        return { included: false, reason: "incompleteAnalysis", known: 0, unknown: 0 };
    }
    const learned = learnedIndices(findLexicalMatches({ spans: buildLexicalHighlightSpans(cue.tokens) }, words));
    const speakers = speakerSpans(cue.sentence);
    let known = 0, unknown = 0;
    for (const [index, unit] of cue.tokens.entries()) {
        const reason = countReason(unit, learned.has(index), true, speakers);
        if (reason === "learned") known++;
        else if (reason === "unknown") unknown++;
    }
    if (!known && !unknown) {
        return { included: false, reason: "noEligibleUnits", known: 0, unknown: 0 };
    }
    return { included: true, known, unknown };
}

export function calculateVocabularyCoverage(cues: CoverageCue[], words: Map<string, AnkiRuntimeWordInfo>) {
    const total = newTotals();
    const episodes = new Map<number, CoverageTotals & { title: string }>();
    const unique = new Map<string, { known: number; unknown: number }>();
    for (const cue of cues) {
        let episode = episodes.get(cue.episodeId);
        if (!episode) {
            episode = { ...newTotals(), title: cue.episode };
            episodes.set(cue.episodeId, episode);
        }
        if (!/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(cue.sentence)) {
            recordExclusion("noJapaneseText", total, episode); continue;
        }
        if (!isCompleteLexicalAnalysis(cue.sentence, cue.tokens)) {
            recordExclusion("incompleteAnalysis", total, episode); continue;
        }
        const learned = learnedIndices(findLexicalMatches({ spans: buildLexicalHighlightSpans(cue.tokens) }, words));
        const speakers = speakerSpans(cue.sentence);
        let known = 0, unknown = 0;
        for (const [index, unit] of cue.tokens.entries()) {
            const reason = countReason(unit, learned.has(index), true, speakers);
            if (reason !== "learned" && reason !== "unknown") continue;
            const key = normalizeHighlightWord(unit.lemma || unit.surface);
            const entry = unique.get(key) ?? { known: 0, unknown: 0 };
            if (reason === "learned") { known++; entry.known++; } else { unknown++; entry.unknown++; }
            unique.set(key, entry);
        }
        if (!known && !unknown) { recordExclusion("noEligibleUnits", total, episode); continue; }
        for (const target of [total, episode]) {
            target.known += known; target.total += known + unknown;
            target.bins[Math.min(5, unknown)]++;
        }
    }
    return { total, episodes, unique };
}

async function coverageWords(signal: AbortSignal) {
    const [anki, basic] = await Promise.all([
        apiJson<{ data?: { words?: Record<string, AnkiRuntimeWordInfo> } }>("/known-anki-words", { signal }),
        apiJson<{ words?: unknown[] }>("/known-basic-words", { signal })
    ]);
    if (!anki.response.ok || !basic.response.ok || !anki.data.data?.words || !Array.isArray(basic.data.words)) throw new Error(lt("reportFailed"));
    const words = new Map<string, AnkiRuntimeWordInfo>();
    for (const [raw, info] of Object.entries(anki.data.data.words)) {
        const key = normalizeHighlightWord(raw);
        if (key) words.set(key, { status: pickBetterStatus(words.get(key)?.status, info?.status || "unknown") });
    }
    for (const raw of basic.data.words) {
        const key = normalizeHighlightWord(raw);
        if (key) words.set(key, { status: "mature" });
    }
    return words;
}

function render(output: HTMLElement, { total, episodes, unique }: ReturnType<typeof calculateVocabularyCoverage>, meta: { subtitleEpisodeCount?: number; episodeCount?: number }) {
    output.replaceChildren();
    const lines = (t: CoverageTotals) => t.bins.reduce((a,b) => a+b,0);
    const count = lines(total);
    const el = (tag: string, cls: string, text = "") => {
        const node = document.createElement(tag); node.className = cls; node.textContent = text; return node;
    };
    const cards = el("div", "coverage-cards"); output.append(cards);
    const card = (parent: HTMLElement, label: string, value: string, tone = "") => {
        const node = el("div", "coverage-card " + tone);
        node.append(el("span","",label),el("strong","",value)); parent.append(node);
    };
    card(cards,lt("coverageTokens"),percent(total.known,total.total),"coverage-purple");
    card(cards,lt("coverageUnique"),percent([...unique.values()].filter(x=>!x.unknown).length,unique.size),"coverage-purple");
    card(cards,"i+0",percent(total.bins[0],count),"coverage-green");
    card(cards,lt("coverageMining"),percent(total.bins[1],count),"coverage-gold");
    const section = (label: string) => {
        const node = el("section","coverage-section"); node.append(el("h3","",label)); output.append(node); return node;
    };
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
    const level = total.total && count ? [[98,90],[95,80],[90,70],[80,50],[65,25]].findIndex(([w,c])=>total.known/total.total*100>=w && total.bins[0]/count*100>=c) : -2;
    const rank = level < 0 ? 5 : level;
    const comfort = level === -2 ? "—" : lt((["coverageEasy","coverageComfortable","coverageModerate","coverageAttention","coverageHard","coverageVeryHard"] as const)[rank]);
    rec.append(el("span","coverage-muted",lt("coverageComfort")),el("h4",level===-2?"coverage-muted":"coverage-comfort-"+rank,comfort));
    const scale=el("div","coverage-scale");
    for(let i=0;i<6;i++) scale.append(el("span",level!==-2 && i<6-rank?"coverage-scale-active coverage-comfort-"+rank:""));
    rec.append(scale);
    if(count && total.total) rec.append(el("p","",lt((["coverageAdviceVeryEasy","coverageAdviceEasy","coverageAdviceMedium","coverageAdviceAttention","coverageAdviceHard","coverageAdviceVeryHard"] as const)[rank])));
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
    const rows=[...episodes.values()];
    const ns="http://www.w3.org/2000/svg";
    const svg=document.createElementNS(ns,"svg"); svg.setAttribute("viewBox","0 0 800 260"); svg.setAttribute("role","img"); svg.setAttribute("aria-label",lt("coverageByEpisode"));
    const draw=(tag:string,attrs:Record<string,string>,label="")=>{const node=document.createElementNS(ns,tag); for(const [k,v] of Object.entries(attrs))node.setAttribute(k,v); node.textContent=label; svg.append(node);return node;};
    const x=(i:number)=>48+ i*730/Math.max(1,rows.length-1);
    const y=(v:number)=>220-v*2;
    for(const v of [0,25,50,75,100]){draw("line",{x1:"48",x2:"778",y1:String(y(v)),y2:String(y(v)),stroke:"currentColor",opacity:".12"});draw("text",{x:"40",y:String(y(v)+4),"text-anchor":"end",fill:"currentColor","font-size":"11",opacity:".7"},v+"%");}
    const series=[{color:"#b4a1ef",value:(t:CoverageTotals)=>t.total?t.known/t.total*100:null},{color:"#76c8a4",value:(t:CoverageTotals)=>lines(t)?t.bins[0]/lines(t)*100:null}];
    for(const item of series){let path="",connected=false;rows.forEach((row,i)=>{const v=item.value(row);if(v===null){connected=false;return;}path+=(connected?" L":" M")+x(i)+" "+y(v);connected=true;});draw("path",{d:path,fill:"none",stroke:item.color,"stroke-width":"2.5"});rows.forEach((row,i)=>{const v=item.value(row);if(v===null)return;const dot=draw("circle",{cx:String(x(i)),cy:String(y(v)),r:"3.5",fill:item.color});const title=document.createElementNS(ns,"title");title.textContent=row.title+" · "+v.toFixed(1)+"%";dot.append(title);});}
    rows.forEach((_,i)=>{if(i===0||i===rows.length-1||i%Math.max(1,Math.ceil(rows.length/12))===0)draw("text",{x:String(x(i)),y:"242","text-anchor":"middle",fill:"currentColor","font-size":"11"},String(i+1));});
    const chartLegend=el("div","coverage-legend");chartLegend.append(el("span","coverage-purple",lt("coverageTokens")),el("span","coverage-green","i+0"));chart.append(chartLegend,svg);
    const excludedReasons = total.excludedReasons;
    const exclusionBreakdown = excludedReasons && total.excluded > 0
        ? ` (${lt("coverageExcludedNoJapanese")}: ${excludedReasons.noJapaneseText}, ${lt("coverageExcludedIncomplete")}: ${excludedReasons.incompleteAnalysis}, ${lt("coverageExcludedNoEligible")}: ${excludedReasons.noEligibleUnits})`
        : "";
    output.append(el("p","coverage-muted",lt("coverageEpisodes")+": "+(meta.subtitleEpisodeCount??"—")+" / "+(meta.episodeCount??"—")+" · "+lt("coverageAnalyzed")+": "+count+" · "+lt("coverageExcluded")+": "+total.excluded+exclusionBreakdown));
            const table = document.createElement("table");
            const row = (cells: string[], header = false) => {
                const tr = table.insertRow();
                for (const value of cells) { const cell = document.createElement(header ? "th" : "td"); cell.textContent = value; tr.append(cell); }
            };
            row([lt("coverageEpisodes"), lt("coverageTokens"), "i+0", "i+1"], true);
            for (const episode of episodes.values()) row([episode.title, percent(episode.known, episode.total), percent(episode.bins[0], lines(episode)), percent(episode.bins[1], lines(episode))]);
            const details = document.createElement("details"); const summary = document.createElement("summary"); summary.textContent = lt("coverageEpisodes"); details.append(summary, table); output.append(details);
            const heading = document.createElement("h3"); heading.textContent = lt("coverageUnknown"); output.append(heading);
            const list = document.createElement("ol");
            for (const [word, counts] of [...unique].filter(([, x]) => x.unknown).sort((a,b) => b[1].unknown - a[1].unknown).slice(0, 100)) {
                const li = document.createElement("li"); li.textContent = word + " — " + counts.unknown; list.append(li);
            }
            const unknownDetails = document.createElement("details"); const unknownSummary = document.createElement("summary"); unknownSummary.textContent = heading.textContent; heading.remove(); unknownDetails.append(unknownSummary, list); output.append(unknownDetails);

}

function bindCoverage() {
    const output = document.getElementById("vocabularyCoverageOutput");
    let active: AbortController | undefined;
    let activeId = "";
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
        const cacheKey = "bunmine.coverage.v1." + id;
        let saved: any;
        try { saved = JSON.parse(localStorage.getItem(cacheKey) || "null"); } catch { /* unavailable */ }
        if (saved && !output.childElementCount) {
            try { render(output, { total: saved.total, episodes: new Map(saved.episodes), unique: new Map(saved.unique) }, { subtitleEpisodeCount: saved.subtitleEpisodeCount ?? saved.episodes.length, episodeCount: saved.episodeCount ?? saved.episodes.length }); } catch { output.replaceChildren(); }
        }
        if (!output.childElementCount) output.textContent = lt("preparingReport");
        try {
            const [words, source] = await Promise.all([
                coverageWords(signal),
                apiJson<{ revision?: string }>(`/library/series/${encodeURIComponent(series.id)}/vocabulary-coverage/revision`, { signal })
            ]);
            if (!source.response.ok || !source.data.revision) throw new Error(lt("reportFailed"));
            const signature = JSON.stringify([...words].map(([key, info]) => [key, info.status]).sort((a,b) => String(a[0]).localeCompare(String(b[0]))));
            const hash = crypto.subtle ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signature))), x => x.toString(16).padStart(2,"0")).join("") : signature;
            if (signal.aborted) return;
            if (!force && saved?.revision === source.data.revision + ":" + hash && output.childElementCount) return;
            const started = await libraryStartJob(`/library/series/${encodeURIComponent(series.id)}/vocabulary-coverage`, { method: "POST", signal });
            const job = started.data.job as LibraryJobData["job"];
            if (!started.response.ok || !job?.id) throw new Error(lt("reportFailed"));
            const result = await pollLibraryJob(job.id, { failureMessage: lt("reportFailed"), signal });
            if (signal.aborted) return;
            if (!result || !Array.isArray(result.cues)) throw new Error(result?.error || lt("reportFailed"));
            const revision = result.revision + ":" + hash;
            let calculated: ReturnType<typeof calculateVocabularyCoverage> | undefined;
            try {
                const saved = JSON.parse(localStorage.getItem(cacheKey) || "null");
                if (!force && saved?.revision === revision) calculated = { total: saved.total, episodes: new Map(saved.episodes), unique: new Map(saved.unique) };
            } catch { /* cache is optional */ }
            const { total, episodes, unique } = calculated ?? calculateVocabularyCoverage(result.cues as CoverageCue[], words);
            if (signal.aborted) return;
            try { localStorage.setItem(cacheKey, JSON.stringify({ revision, total, episodes: [...episodes], unique: [...unique], subtitleEpisodeCount: result.subtitleEpisodeCount, episodeCount: result.episodeCount })); } catch { /* quota */ }
            render(output, { total, episodes, unique }, {
                subtitleEpisodeCount: typeof result.subtitleEpisodeCount === "number" ? result.subtitleEpisodeCount : undefined,
                episodeCount: typeof result.episodeCount === "number" ? result.episodeCount : undefined,
            });
        } catch (error) {
            if (!signal.aborted) { const message = error instanceof Error ? error.message : lt("reportFailed"); if (output.childElementCount) { const note = document.createElement("p"); note.textContent = message; output.append(note); } else output.textContent = message; }
        } finally { if (active === controller) active = undefined; }
    };
    document.addEventListener("coverage-series-changed", () => void load());
    document.addEventListener("coverage-tools-opened", () => void load());
    document.getElementById("refreshVocabularyCoverageBtn")?.addEventListener("click", () => void load(true));
}

export function bindVocabularyReportController() {
    bindCoverage();
    const modal = document.getElementById("vocabularyReportModal"); const open = document.getElementById("exportVocabularyBtn");
    let controller: AbortController | null = null;
    const close = () => { controller?.abort(); modal?.classList.add("hidden"); };
    open?.addEventListener("click", () => modal?.classList.remove("hidden"));
    document.getElementById("closeVocabularyReportBtn")?.addEventListener("click", close);
    document.getElementById("cancelVocabularyReportBtn")?.addEventListener("click", close);
    document.getElementById("confirmVocabularyReportBtn")?.addEventListener("click", () => {
        if (!currentOpenedSeriesState.value) return;
        controller?.abort();
        controller = new AbortController();
        void downloadVocabularyReport(currentOpenedSeriesState.value.id, document, controller.signal).catch(() => undefined);
    });
}
