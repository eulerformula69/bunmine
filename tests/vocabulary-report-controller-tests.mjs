import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom("library");

const context = await import("../dist/esm/library/vocabulary-report-controller.js");
const { currentOpenedSeriesState, currentOpenedEpisodesState } = await import("../dist/esm/library/library-state.js");
const { lt, libraryCurrentLangState } = await import("../dist/esm/library/library-i18n.js");
currentOpenedSeriesState.value = { id: 21 };
const total = { known: 1, total: 2, excluded: 0, excludedReasons: {}, bins: [0, 1, 0, 0, 0, 0] };
const point = { date: "2026-12-23T12:30:00Z", source: "a", known: 1, total: 2, complete: 0, cues: 1, episodes: 1 };
let result = {
    history: [point, { ...point, date: "2026-12-22T12:30:00Z", known: 1, total: 4 }],
    total, episodes: [[1, { ...total, title: "Episode 1" }]], revision: "r1",
    unique: [["猫", { known: 1, unknown: 1, total: 4 }], ["犬", { known: 0, unknown: 1 }]]
};
const calls = [];
let noCoverageSource = false;
let revisionRequest, revisionResponse;
let snapshotUpdatedAt = "2026-12-23T12:30:00Z";
globalThis.fetch = async url => {
    calls.push(url);
    if (url.endsWith("/revision") && noCoverageSource) {
        return Response.json({ ok: false, error: { code: "COVERAGE_SOURCE_UNAVAILABLE", message: "No subtitles" } }, { status: 409 });
    }
    if (url.endsWith("/revision")) {
        if (revisionRequest) await revisionRequest;
        return revisionResponse ?? Response.json({ revision: "r1", lastObservation: point.date, snapshotUpdatedAt });
    }
    if (url.endsWith("/vocabulary-coverage")) return Response.json({ job: { id: "sample" } });
    if (url.endsWith("/jobs/sample")) return Response.json({ job: { status: "completed", result } });
    throw new Error(url);
};
context.bindVocabularyReportController();
document.dispatchEvent(new Event("coverage-tools-opened"));
await new Promise(resolve => setTimeout(resolve, 20));
const output = document.getElementById("vocabularyCoverageOutput");
assert.match(output.textContent, /50.0%/);
assert.match(output.textContent, /Episode 1/);
assert.match(output.querySelector(".coverage-history summary").textContent, /\+25\.00/);
assert.equal(output.querySelectorAll(".coverage-history tr").length, 3);
assert.match(output.textContent, /犬/);
document.dispatchEvent(new Event("coverage-tools-opened"));
await new Promise(resolve => setTimeout(resolve, 20));
assert.equal(calls.length, 4);
assert.ok(calls.at(-1).endsWith("/revision"));

const nextEpisodes = [
    { id: 11, episodeNumber: 1, title: "First story", completed: true, hasVideo: true, subtitleFileId: 512 },
    { id: 19, episodeNumber: 2, title: "Episode 02", hasVideo: true, hasSubtitle: false },
    { id: 25, episodeNumber: 3, title: "Third story", hasVideo: true, subtitleFileId: 502 },
    { id: 30, episodeNumber: 4, title: "Ignored special", hasVideo: true, isIgnored: true },
    { id: 41, episodeNumber: 5, title: "Empty analysis", hasVideo: true },
];
const first = { ...total, known: 99, total: 100, bins: [9, 1, 0, 0, 0, 0], title: "Old first label" };
const third = { ...total, known: 70, total: 100, bins: [3, 0, 0, 7, 0, 0], title: "Old third label" };
const empty = { ...total, known: 0, total: 0, bins: [0, 0, 0, 0, 0, 0], title: "Empty analysis" };
result = {
    total: { ...total, known: 169, total: 200, bins: [12, 1, 0, 7, 0, 0] },
    episodes: [[25, third], [41, empty], [11, first]],
    unique: [], revision: "r1", history: [point], episodeCount: 4, subtitleEpisodeCount: 3, analyzedEpisodeCount: 2,
    snapshotUpdatedAt,
    sourceTracks: [
        {episodeId: 11, trackId: 501, filename: "alternate<safety>.srt", analysisStatus: "analyzed"},
        {episodeId: 19, trackId: null, filename: null, analysisStatus: "no_text"},
        {episodeId: 25, trackId: 502, filename: "same.srt", analysisStatus: "analyzed"},
        {episodeId: 41, trackId: 504, filename: "other.srt", analysisStatus: "no_tokens"},
    ],
};
currentOpenedSeriesState.value = { id: 22, episodesCount: 4, completedEpisodes: 1 };
currentOpenedEpisodesState.value = nextEpisodes;

const refresh = async () => {
    document.getElementById("refreshVocabularyCoverageBtn").click();
    await new Promise(resolve => setImmediate(resolve));
};
const rowsForEpisodes = () => [...output.querySelectorAll("tr[data-episode-id]")];
const episodeId = node => Number(node.dataset.episodeId);
const markedEpisode = () => rowsForEpisodes().filter(row => row.getAttribute("aria-current") === "true").map(episodeId);

for (const language of ["en", "ru", "ja"]) {
    libraryCurrentLangState.value = language;
    await refresh();
    const rows = rowsForEpisodes();
    assert.deepEqual(rows.map(episodeId), [11, 19, 25, 41], "use library order and omit ignored episodes");
    for (const [row, episode] of rows.map((row, i) => [row, nextEpisodes.filter(item => !item.isIgnored)[i]])) {
        const label = row.cells[0].textContent;
        if (episode.id === 19) {
            assert.ok(label.startsWith(lt("episodeLabel", { number: 2 })), "localize the numbered placeholder");
            assert.ok(!label.includes("Episode 02"), "do not repeat a generic episode name");
        } else {
            assert.ok(label.includes(episode.title), "keep meaningful library titles");
        }
        assert.match(label, new RegExp("(^|\\D)" + episode.episodeNumber + "(\\D|$)"), "preserve episode numbers");
    }
    const [early, missing, late, emptyRow] = rows;
    const containsLabel = (row, key) => [...row.cells].some(cell => cell.textContent.trim().startsWith(lt(key)));
    assert.ok(early.querySelector(".coverage-episode-note")?.textContent.startsWith(
        lt("coverageAnalysisAlternate", {file: "alternate<safety>.srt"})));
    assert.equal(early.querySelector("button.coverage-files-link")?.textContent, lt("coverageOpenFiles"));
    assert.ok(!early.querySelector("safety"), "the subtitle name is displayed as text, not markup");
    assert.equal(late.querySelector(".coverage-episode-note"), null, "normal playback/analysis tracks match");
    assert.equal(missing.querySelector(".coverage-episode-note")?.textContent, lt("coverageAnalysisNoText"));
    assert.equal(emptyRow.querySelector(".coverage-episode-note")?.textContent, lt("coverageAnalysisNoTokens"));
    assert.ok(containsLabel(early, "coverageEasy"), "99% words / 90% i+0 is Very easy");
    assert.ok(containsLabel(late, "coverageHard"), "70% words / 30% i+0 is Hard");
    assert.match(early.textContent, /99\.0%/);
    assert.match(late.textContent, /70\.0%/);
    const overall = output.querySelector("h4.coverage-comfort-3");
    assert.equal(overall?.textContent, lt("coverageAttention"), "season still uses the joint thresholds on aggregate totals");
    const heading = overall.closest("section");
    assert.equal(heading?.querySelector("h3")?.textContent, lt("coverageTitleDifficulty"));
    assert.ok(heading?.textContent.includes(lt("coverageRatedEpisodes", {rated: 2, total: 4})));
    assert.equal(heading?.querySelector(".coverage-freshness")?.dataset.state, "current");
    assert.equal(heading?.querySelector(".coverage-snapshot")?.hidden, false);
    const episodeDetails = output.querySelector("details.coverage-episode-details");
    assert.ok(episodeDetails?.querySelector("summary")?.textContent.startsWith(lt("coverageByEpisodeDifficulty")));
    assert.ok(episodeDetails.open, "the difficulty of all episodes is visible without expanding a control");
    assert.ok(rows.every(row => episodeDetails.contains(row)));
    const comesBefore = (left, right) => Boolean(left.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING);
    assert.equal(overall.closest("section").nextElementSibling, episodeDetails, "show all episode ratings directly after the overall rating");
    for (const selector of [".coverage-history", ".coverage-stack", "svg[role=img]"]) {
        const secondary = output.querySelector(selector);
        assert.ok(secondary && comesBefore(episodeDetails, secondary), "episode ratings come before " + selector);
    }
    for (const unrated of [missing, emptyRow]) {
        assert.ok(!unrated.dataset.coverageRank, "missing or unanalyzable episodes have no rank");
        assert.doesNotMatch(unrated.textContent, /[0-9]\s*%/, "missing data is not zero-percent coverage");
        assert.ok(containsLabel(unrated, "coverageNoRating"), "missing data is shown in localized text");
    }
    assert.deepEqual(markedEpisode(), [19], "highlight the next episode even without a score");
    assert.equal(output.querySelector(".coverage-next"), null, "do not duplicate the next episode outside the table");
    assert.ok(missing.cells[0].textContent.includes(lt("coveragePlaybackEpisode")), "next marker is readable without color");
    const chart = output.querySelector("svg[role=img]");
    assert.deepEqual([...chart.querySelectorAll("text")].map(t => t.textContent).filter(t => !t.endsWith("%")),
        ["1", "2", "3", "5"], "chart labels preserve library episode numbers");
    const dots = [...chart.querySelectorAll("circle[data-episode-id]")].map(episodeId);
    assert.deepEqual(dots.sort((a, b) => a - b), [11, 11, 25, 25], "only analyzed episodes have points");
    const paths = [...chart.querySelectorAll("path[d]")].map(path => path.getAttribute("d"));
    assert.deepEqual(paths.map(path => [...path.matchAll(/[ML]/g)].map(command => command[0])), [["M", "M"], ["M", "M"]],
        "both plots break at the missing episode instead of drawing a connecting line");
}

currentOpenedEpisodesState.value = nextEpisodes.map(episode =>
    episode.id === 25 ? { ...episode, currentTimeSeconds: 30 } : episode);
currentOpenedSeriesState.value = { ...currentOpenedSeriesState.value, inProgressEpisodes: 1 };
const beforeReopen = calls.length;
document.dispatchEvent(new Event("coverage-tools-opened"));
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls.length, beforeReopen + 1, "reopen should keep the cached coverage");
assert.deepEqual(markedEpisode(), [25], "follow the library resume target over an unstarted episode");
assert.equal(new Set([...output.querySelectorAll("svg circle[data-episode-id]")].map(dot => dot.getAttribute("r"))).size,
    1, "the table is the only next/resume highlight");

const filesTab = document.getElementById("filesTabButton");
let filesOpened = 0;
filesTab.addEventListener("click", () => { filesOpened++; });
rowsForEpisodes()[0].querySelector("button.coverage-files-link").click();
assert.equal(filesOpened, 1, "an alternate source goes to the existing Files tab");
assert.equal(document.activeElement, filesTab, "focus moves to the destination tab");
const beforeHiddenSync = calls.length;
document.dispatchEvent(new Event("vocabulary-synced"));
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls.length, beforeHiddenSync, "sync does not wake hidden tools");
document.getElementById("toolsTab").classList.remove("hidden");
document.getElementById("tool-panel-coverage").classList.remove("hidden");
const previousDate = output.querySelector(".coverage-snapshot").textContent;
let releaseRevision;
revisionRequest = new Promise(resolve => { releaseRevision = resolve; });
revisionResponse = Response.json({}, {status: 503});
document.dispatchEvent(new Event("vocabulary-synced"));
await new Promise(resolve => setImmediate(resolve));
assert.equal(output.querySelector(".coverage-freshness").dataset.state, "checking");
assert.equal(rowsForEpisodes().filter(row => row.dataset.coverageRank).length, 2);
releaseRevision();
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls.length, beforeHiddenSync + 1);
assert.equal(output.querySelector(".coverage-freshness").dataset.state, "unverified");
assert.equal(output.querySelector(".coverage-freshness").textContent, lt("coverageSavedUnverified"));
assert.equal(rowsForEpisodes().filter(row => row.dataset.coverageRank).length, 2);
revisionRequest = undefined;
revisionResponse = undefined;
snapshotUpdatedAt = "2026-12-24T12:30:00Z";
document.dispatchEvent(new Event("vocabulary-synced"));
await new Promise(resolve => setImmediate(resolve));
assert.equal(calls.length, beforeHiddenSync + 2, "same-data sync revalidates cheaply without a fresh analysis job");
assert.equal(output.querySelector(".coverage-freshness").hidden, true);
assert.notEqual(output.querySelector(".coverage-snapshot").textContent, previousDate);
assert.equal(JSON.parse(localStorage.getItem("bunmine.coverage.v2.22")).snapshotUpdatedAt, snapshotUpdatedAt);

noCoverageSource = true;
await refresh();
assert.deepEqual(rowsForEpisodes().map(episodeId), [11, 19, 25, 41], "keep library rows without a text source");
assert.ok(rowsForEpisodes().every(row => row.cells[1].textContent.startsWith(lt("coverageNoRating"))));
assert.equal(output.querySelector(".coverage-freshness").dataset.state, "unavailable");
assert.equal(localStorage.getItem("bunmine.coverage.v2.22"), null, "don't resurrect cached data after an explicit unavailable source");
assert.deepEqual(markedEpisode(), [25], "lack of text does not change the library resume target");
assert.equal(output.querySelectorAll("svg circle[data-episode-id]").length, 0, "don't show stale data points");
assert.ok(output.querySelector("details.coverage-episode-details[open] [aria-current=true]").textContent.includes(lt("coverageNoRating")));
assert.equal(output.querySelector(".coverage-next"), null);

console.log("vocabulary report controller tests passed");

dom.window.close();
