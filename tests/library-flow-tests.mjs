import { performance } from "node:perf_hooks";
const profiling = process.env.BUNMINE_PROFILE_TESTS === "1";
let checkpoint = performance.now();
function mark(label) {
    if (!profiling) return;
    const now = performance.now();
    console.log(`[profile] ${label}: ${(now - checkpoint).toFixed(1)} ms`);
    checkpoint = now;
}
import assert from 'node:assert/strict';
import {installDom} from './dom-environment.mjs';

const dom = installDom('library');
mark("DOM setup");
const calls = [];
globalThis.fetch = async (url, options = {}) => {
    calls.push({url: String(url), options});
    let data = {series: []};
    if (String(url).endsWith('/library/scan')) data = {job: {id: 'scan-1'}};
    if (String(url).endsWith('/library/jobs/scan-1')) data = {job: {status: 'completed', result: {}}};
    return new Response(JSON.stringify(data));
};
const api = await import('../dist/esm/library/library-api.js');
await api.libraryDeleteSeries('a/b');
assert.ok(calls.at(-1).url.endsWith('/library/series/a%2Fb'));
assert.equal(calls.at(-1).options.method, 'DELETE');
const signal = new AbortController().signal;
await api.librarySelectEpisodeSubtitle(12, {filename: 'test.srt'}, signal);
assert.equal(calls.at(-1).options.signal, signal);
assert.deepEqual(JSON.parse(calls.at(-1).options.body), {filename: 'test.srt'});
mark("API contract");
await import('../dist/esm/library/library-bindings.js');
const scan = document.getElementById('scanLibraryBtn');
scan.click();
assert.equal(scan.disabled, true);
for (let attempt = 0; attempt < 20 && scan.disabled; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
}
assert.equal(scan.disabled, false);
const scans = calls.filter(call => call.url.endsWith('/library/scan'));
assert.equal(scans.length, 1);
assert.equal(scans[0].options.method, 'POST');
assert.ok(calls.some(call => call.url.endsWith('/library/jobs/scan-1')));
assert.ok(calls.filter(call => call.url.endsWith('/library/series')).length >= 2);
mark("Initial scan and bindings");
const state = await import('../dist/esm/library/library-state.js');
window.scrollTo = () => {};
const originalFetch = globalThis.fetch;
const rename = document.getElementById("renameSeriesBtn");
const series = {id: 1, title: "Kanon_RAW", episodesCount: 0};
state.currentOpenedSeriesState.value = series;
window.prompt = () => null;
const beforeCancel = calls.length;
rename.click();
assert.equal(calls.length, beforeCancel);
window.prompt = () => " Kanon ";
globalThis.fetch = async (url, options) => {
    if (url.endsWith("/series/1/title")) {
        series.title = JSON.parse(options.body).title;
        series.manualTitle = true;
        return Response.json({ok: true});
    }
    return Response.json(url.endsWith("/series") ? {series: [series]} : {found: true, series, episodes: []});
};
rename.click();
for (let i = 0; i < 30 && rename.disabled; i++) await new Promise(resolve => setTimeout(resolve, 10));
assert.equal(document.getElementById("seriesTitle").textContent, "Kanon");
globalThis.fetch = originalFetch;
(await import('../dist/esm/library/library.js')).closeSeriesView(false);
state.librarySeriesState.value = [
    {id: 1, title: 'Zebra', episodesCount: 10, completedEpisodes: 2},
    {id: 2, title: 'Alpha', episodesCount: 10, completedEpisodes: 8},
];
const sortSelect = document.getElementById('librarySortSelect');
sortSelect.value = 'title';
sortSelect.dispatchEvent(new Event('change', {bubbles: true}));
assert.deepEqual([...document.querySelectorAll('.series-card h3')].map(el => el.textContent), ['Alpha', 'Zebra']);
assert.equal(JSON.parse(localStorage.getItem('bunmineLibraryViewState')).sort, 'title');
document.querySelector('[data-filter="watching"]').click();
assert.equal(sortSelect.value, 'title', 'Filtering preserves the selected sort');
assert.equal(document.querySelector('[data-filter="watching"]').getAttribute('aria-pressed'), 'true');
sortSelect.value = 'progress';
sortSelect.dispatchEvent(new Event('change', {bubbles: true}));
assert.equal(JSON.parse(localStorage.getItem('bunmineLibraryViewState')).sort, 'progress');

for (const language of ['ru', 'ja', 'en']) {
    localStorage.setItem('subtitlePlayerSettings', JSON.stringify({language}));
    const library = await import('../dist/esm/library/library.js');
    library.applyLibraryLanguage();
    library.renderCatalog();
    assert.equal(sortSelect.options.length, 5);
    assert.equal(sortSelect.value, 'progress');
}
mark("Catalog sorting and language");
const episodesTab = document.getElementById('episodesTabButton');
const filesTab = document.getElementById('filesTabButton');
const toolsTab = document.getElementById('toolsTabButton');
episodesTab.focus();
episodesTab.dispatchEvent(new window.KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true}));
assert.equal(document.activeElement, filesTab);
assert.equal(filesTab.getAttribute('aria-selected'), 'true');
assert.equal(document.getElementById('filesTab').classList.contains('hidden'), false);
assert.equal(document.getElementById('episodesTab').classList.contains('hidden'), true);
filesTab.dispatchEvent(new window.KeyboardEvent('keydown', {key:'End', bubbles:true}));
assert.equal(document.activeElement, toolsTab);
toolsTab.dispatchEvent(new window.KeyboardEvent('keydown', {key:'ArrowRight', bubbles:true}));
assert.equal(document.activeElement, episodesTab, 'Arrow navigation wraps');
filesTab.click();
assert.equal(filesTab.tabIndex, 0);
assert.equal(episodesTab.tabIndex, -1);
assert.equal(filesTab.getAttribute('aria-selected'), 'true');
mark("Tab navigation");
const libraryView = await import('../dist/esm/library/library.js');
document.querySelector('[data-filter="all"]').click();
sortSelect.value = 'last-watched';
sortSelect.dispatchEvent(new Event('change', {bubbles: true}));
state.librarySeriesState.value[0].lastWatchedAt = '2026-01-02';
const search = document.getElementById('librarySearchInput');
search.value = 'Alpha';
search.dispatchEvent(new Event('input', {bubbles: true}));
sortSelect.value = 'fixed';
sortSelect.dispatchEvent(new Event('change', {bubbles: true}));
assert.deepEqual([...document.querySelectorAll('.series-card h3')].map(el => el.textContent), ['Alpha']);
search.value = '';
search.dispatchEvent(new Event('input', {bubbles: true}));
const storedView = libraryView.loadLibraryViewState();
assert.equal(storedView.sort, 'fixed');
assert.deepEqual(storedView.fixedOrder, [1, 2]);
Object.assign(libraryView.filterState, storedView);
globalThis.fetch = async () => new Response(JSON.stringify({series: [
    {id: 2, title: 'Alpha', lastWatchedAt: '2026-01-03'},
    {id: 3, title: 'New show', lastWatchedAt: '2026-01-04'},
    {id: 1, title: 'Zebra', lastWatchedAt: '2026-01-02'},
]}));
await libraryView.loadLibrarySeries();
assert.deepEqual([...document.querySelectorAll('.series-card h3')].map(el => el.textContent), ['Zebra', 'Alpha', 'New show']);
assert.deepEqual(libraryView.loadLibraryViewState().fixedOrder, [1, 2, 3]);
const moveEarlier = document.querySelector('[data-series-id="3"] + div [data-order-step="-1"]');
moveEarlier.click();
assert.deepEqual([...document.querySelectorAll('.series-card h3')].map(el => el.textContent), ['Zebra', 'New show', 'Alpha']);
assert.deepEqual(libraryView.loadLibraryViewState().fixedOrder, [1, 3, 2]);
assert.equal(document.activeElement, document.querySelector('[data-series-id="3"] + div [data-order-step="-1"]'));
sortSelect.value = 'last-watched';
sortSelect.dispatchEvent(new Event('change', {bubbles: true}));
assert.deepEqual([...document.querySelectorAll('.series-card h3')].map(el => el.textContent), ['New show', 'Alpha', 'Zebra']);
assert.equal(document.querySelector('[data-order-step]'), null);
sortSelect.value = 'fixed';
sortSelect.dispatchEvent(new Event('change', {bubbles: true}));
await libraryView.loadLibrarySeries();
assert.deepEqual([...document.querySelectorAll('.series-card h3')].map(el => el.textContent), ['Zebra', 'New show', 'Alpha']);
sortSelect.value = 'last-watched';
sortSelect.dispatchEvent(new Event('change', {bubbles: true}));

mark("Fixed ordering");
let ignored = false;
let rejectIgnore = false;
let ignoreRequests = 0;
let finishIgnore;
globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    if (path.endsWith('/ignored')) {
        ignoreRequests += 1;
        if (rejectIgnore) return new Response(JSON.stringify({error: 'Save failed'}), {status: 500});
        await new Promise(resolve => { finishIgnore = resolve; });
        ignored = JSON.parse(options.body).ignored;
        return new Response(JSON.stringify({ok: true}));
    }
    const series = {id: 24, title: 'Show', episodesCount: ignored ? 0 : 1};
    if (path.endsWith('/library/series')) return new Response(JSON.stringify({series: [series]}));
    return new Response(JSON.stringify({series, episodes: [
        {id: 1, hasVideo: true, videoFilename: 'creditless OP.mkv', isIgnored: ignored},
    ]}));
};
window.scrollTo = () => {};
Object.defineProperty(globalThis, 'history', {configurable: true, value: window.history});
await libraryView.openSeries(24);
filesTab.click();
let ignoreButton = document.querySelector('.ignore-episode-btn');
ignoreButton.click();
ignoreButton.click();
assert.equal(ignoreButton.disabled, true);
assert.equal(ignoreRequests, 1, 'Repeated clicks do not submit a second request');
finishIgnore();
for (let attempt = 0; attempt < 30 && document.querySelector('.ignore-episode-btn') === ignoreButton; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
}
assert.equal(document.querySelectorAll('#episodeList .episode-row').length, 0);
assert.equal(document.querySelectorAll('#fileList .file-row').length, 1);
assert.equal(document.querySelector('.ignore-episode-btn').getAttribute('aria-pressed'), 'true');
assert.equal(document.querySelector('.subtitle-file-action'), null);
assert.equal(document.getElementById('filesTab').classList.contains('hidden'), false);
rejectIgnore = true;
ignoreButton = document.querySelector('.ignore-episode-btn');
ignoreButton.click();
for (let attempt = 0; attempt < 30 && ignoreButton.disabled; attempt += 1) await new Promise(resolve => setTimeout(resolve, 5));
assert.equal(ignored, true, 'A failed save keeps the previous classification');
assert.equal(ignoreButton.disabled, false);
rejectIgnore = false;
ignoreButton.click();
finishIgnore();
for (let attempt = 0; attempt < 30 && document.querySelector('.ignore-episode-btn') === ignoreButton; attempt += 1) {
    await new Promise(resolve => setTimeout(resolve, 5));
}
assert.equal(document.querySelectorAll('#episodeList .episode-row').length, 1);
assert.equal(document.querySelector('.ignore-episode-btn').getAttribute('aria-pressed'), 'false');
const episode = {id: 1, title: 'Episode 1', hasVideo: true, currentTimeSeconds: 120, durationSeconds: 0};
assert.equal(libraryView.renderEpisodeRow(episode).querySelector('.episode-main p').textContent.includes('/ 0m'), false,
    'Unknown duration must not look like a zero-minute episode');
assert.ok(libraryView.renderEpisodeRow({...episode, durationSeconds: 600}).querySelector('.episode-main p').textContent.includes('2m / 10m'));
mark("Ignore and restore episode");
let hasSubtitle = true;
globalThis.fetch = async (url) => {
    const path = String(url);
    if (path.endsWith('/library/scan')) {
        hasSubtitle = false;
        return new Response(JSON.stringify({job: {id: 'scan-1'}}));
    }
    if (path.endsWith('/library/jobs/scan-1')) return new Response(JSON.stringify({job: {status: 'completed', result: {}}}));
    const series = {id: 24, title: 'Show', episodesCount: 1};
    return new Response(JSON.stringify(path.endsWith('/library/series') ? {series: [series]} : {
        series, episodes: [{id: 1, hasVideo: true, hasSubtitle, subtitleFilename: 'Subs/Japanese/Show.srt'}],
    }));
};
await libraryView.openSeries(24);
assert.ok(document.querySelector('.subtitle-filename').textContent.includes('Show.srt'));
for (let run = 0; run < 2; run += 1) {
    scan.click();
    for (let attempt = 0; attempt < 30 && scan.disabled; attempt += 1) await new Promise(resolve => setTimeout(resolve, 5));
    assert.equal(scan.disabled, false);
    assert.equal(state.currentOpenedEpisodesState.value[0].hasSubtitle, false);
    assert.equal(document.querySelector('.subtitle-filename').textContent.includes('Show.srt'), false);
}
mark("Repeated scans");
const navigation = {href: ''};
const nextEpisodeUrl = '/player?serialID=24&episodeId=11';
Object.defineProperty(globalThis, 'location', {configurable: true, value: navigation});
globalThis.fetch = async () => new Response(JSON.stringify({
    series: {id: 24, title: 'Between episodes', episodesCount: 3},
    episodes: [
        {id: 1, hasVideo: true, completed: true},
        {id: 2, hasVideo: true, completed: false, currentTimeSeconds: 0, playerUrl: nextEpisodeUrl},
    ],
}));
await libraryView.openSeries(24);
assert.equal(document.getElementById('seriesPrimaryAction').getAttribute('href'), nextEpisodeUrl);
const nextEpisodeRow = document.querySelectorAll('#episodeList .episode-row')[1];
assert.equal(nextEpisodeRow.querySelector('a').getAttribute('href'), nextEpisodeUrl);
nextEpisodeRow.querySelector('h3').click();
assert.equal(navigation.href, nextEpisodeUrl);
for (const completedEpisodes of [0, 1]) {
    navigation.href = '';
    const card = libraryView.renderSeriesCard({id: 24, title: 'Between episodes', episodesCount: 3, completedEpisodes});
    card.querySelector('.card-action').click();
    for (let attempt = 0; attempt < 20 && !navigation.href; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(navigation.href, nextEpisodeUrl, 'The playback button opens the next episode even without saved time');
}
const earlierEpisodeUrl = '/player?serialID=25&episodeId=3';
const laterEpisodeUrl = '/player?serialID=25&episodeId=7';
const fallbackEpisodeUrl = '/player?serialID=25&episodeId=5';
const resumedSeries = {
    id: 25, title: 'Two episodes in progress', episodesCount: 5,
    completedEpisodes: 1, currentTimeSeconds: 180, inProgressEpisodes: 3,
    resumeEpisode: {id: 14, episodeNumber: 3, seasonNumber: 1, title: 'Episode 3'},
};
const resumableEpisodes = [
    {id: 12, episodeNumber: 1, hasVideo: true, isIgnored: true, currentTimeSeconds: 1200, playerUrl: '/ignored'},
    {id: 13, episodeNumber: 2, hasVideo: false, currentTimeSeconds: 1140, playerUrl: '/missing-video'},
    {id: 14, episodeNumber: 3, hasVideo: true, currentTimeSeconds: 180, playerUrl: earlierEpisodeUrl},
    {id: 15, episodeNumber: 4, hasVideo: true, currentTimeSeconds: 1300, completed: true, playerUrl: '/completed'},
    {id: 16, episodeNumber: 5, hasVideo: true, currentTimeSeconds: 0, playerUrl: fallbackEpisodeUrl},
    {id: 17, episodeNumber: 7, hasVideo: true, currentTimeSeconds: 1020, playerUrl: laterEpisodeUrl},
];
let detailEpisodes = resumableEpisodes;
globalThis.fetch = async () => Response.json({
    series: {id: resumedSeries.id, title: resumedSeries.title, episodesCount: resumedSeries.episodesCount},
    episodes: detailEpisodes,
});
const assertOpens = async (card, expectedUrl) => {
    navigation.href = '';
    card.querySelector('.card-action').click();
    for (let attempt = 0; attempt < 20 && !navigation.href; attempt += 1) {
        await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(navigation.href, expectedUrl);
};
const card = libraryView.renderSeriesCard(resumedSeries);
const cardNote = card.querySelector('.continue-note').textContent;
assert.match(cardNote, /\b3\b.*\b3m\b/, 'the catalog names the episode whose position it shows');
assert.doesNotMatch(cardNote, /\b17m\b/);
await assertOpens(card, earlierEpisodeUrl);
await libraryView.openSeries(resumedSeries.id);
assert.equal(document.getElementById('seriesPrimaryAction').getAttribute('href'), earlierEpisodeUrl);
assert.match(document.getElementById('seriesCurrentEpisode').textContent, /\b3\b.*\b3m\b/,
    'the detail header and button describe the same playable episode');

detailEpisodes = resumableEpisodes.map(item =>
    [3, 7].includes(item.episodeNumber) ? {...item, completed: true} : item);
const betweenEpisodes = libraryView.renderSeriesCard({
    ...resumedSeries, resumeEpisode: null, currentTimeSeconds: 0, completedEpisodes: 3,
});
assert.equal(betweenEpisodes.querySelector('.continue-note'), null,
    'an untouched next episode has no resume timestamp');
await assertOpens(betweenEpisodes, fallbackEpisodeUrl);
await libraryView.openSeries(resumedSeries.id);
assert.equal(document.getElementById('seriesPrimaryAction').getAttribute('href'), fallbackEpisodeUrl);
const fallbackLabel = document.getElementById('seriesCurrentEpisode').textContent;
assert.match(fallbackLabel, /\b5\b/);
assert.doesNotMatch(fallbackLabel, /\d+m\b/, 'the untouched episode has no timestamp even in details');



mark("Playback navigation");
state.librarySeriesState.value = Array.from({length: 150}, (_, i) => ({
    id: i + 1, title: "Test " + (i + 1), coverUrl: "/cover/" + i,
}));
Object.assign(libraryView.filterState, {filter: "all", sort: "fixed", query: "", fixedOrder: []});
let trigger;
globalThis.IntersectionObserver = class {
    constructor(callback) { trigger = () => callback([{isIntersecting: true}], this); }
    observe() {}
    disconnect() {}
};
libraryView.renderCatalog();
const grid = document.getElementById("seriesGrid");
const more = document.getElementById("loadMoreSeries");
const initial = grid.childElementCount;
assert.ok(initial > 0 && initial < 150);
assert.equal(grid.querySelector("img").loading, "lazy");
trigger();
assert.ok(grid.childElementCount > initial);
const boundary = grid.childElementCount;
grid.lastElementChild.querySelector('[data-order-step="1"]').click();
assert.equal(document.activeElement.closest(".series-order-slot").querySelector("article").dataset.seriesId, String(boundary));
const late = trigger;
search.value = "Test 149";
search.dispatchEvent(new Event("input", {bubbles: true}));
late();
assert.equal(grid.childElementCount, 1);
assert.equal(grid.querySelector("article").dataset.seriesId, "149");
assert.ok(more.hidden);
search.value = "";
search.dispatchEvent(new Event("input", {bubbles: true}));
more.click();
assert.ok(grid.contains(document.activeElement));
for (let i = 0; i < 10 && !more.hidden; i++) more.click();
assert.equal(new Set([...grid.querySelectorAll("article")].map(node => node.dataset.seriesId)).size, 150);
assert.ok(more.hidden);
dom.window.close();
mark("DOM teardown");
if (profiling) process.once("beforeExit", () => mark("Event loop drain"));
