import { performance } from "node:perf_hooks";
const profiling = process.env.BUNMINE_PROFILE_TESTS === "1";
let checkpoint = performance.now();
function mark(label) {
    if (!profiling) return;
    const now = performance.now();
    console.log(`[profile] ${label}: ${(now - checkpoint).toFixed(1)} ms`);
    checkpoint = now;
}
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { installDom } from "./dom-environment.mjs";
const dom = installDom();

import { execFileSync } from "node:child_process";

mark("DOM setup");
const corpus = [
    "南極まで来て　足手まといは嫌でしょ",
    "足手まとい",
    "買わなかった",
    "これは見るし学校で勉強する",
    "頑丈なものですね",
    "これが夢だ。いつだったろう。",
    "これ",
    "ありがとう",
    "ありがとう！とう",
    "とう",
    "食べてしまった。",
    "しまった",
    "食べてしまった",
    "読めば分かる。",
    "読めば",
    "机を並べた。",
    "ひもが切れた。",
    "ねこがいる。",
    "ねこ",
    "ニンジンが嫌いだ。",
    "ニンジン",
    "サーバが落ちた。",
    "サーバ",
    "ﾃﾚﾋﾞを見る。",
    "気をつけた。",
    "気をつけた",
    "お疲れ様でした。",
    "お疲れ様",
    "𠮟られた。😀叱られた。",
    "叱られた",
    "コンピューターのプログラミングはチンプンカンプンだ。",
    "サーバー",
    "あっ、食べて仕舞った。",
    "今日は学校に行ったよ。",
    "今日",
    "あっ、そうか。",
    "あっ",
    "そうか",
    "食べる",
    "そうなの？",
    "気をつける",
    "食べさせられたくなかった",
    "机を並べた",
    "並ぶ",
    "学校、学校。",
    "😀待ってください",
    "待つ",
    "待ってください",
    "本を仕舞った。",
    "猫が来た。",
    "料理した。",
    "料理した",
    "料理する",
    "人気", "生物", "東京都立", "食べて寝る", "食べさせられた", "雨が降りそうだ", "食べた",
    "本当にありがとうございます", "ますます あいつらしいな→", "ぬいぐるみとか？", "縫いぐるみ", "橋を渡る", "箸を使う",
    "火照る", "手折る", "御簾", "玉玉", "鱚", "櫺子", "疎漏", "掏る",
    "揚げる", "挙げる", "押さえる", "捕まる", "交替", "昇る", "載る", "交ぜる", "抑へる", "抑も",
    "ごまかす", "誤魔化す", "胡麻化す", "ごまかした", "誤魔化した", "ごまかさない",
    "しくじる", "失敗る", "ふてぶてしい", "太々しい", "ふてぶてしかった", "掛ける", "賭ける", "かざす", "翳す",
    "しばれる", "しばれた", "凍れる"
];
mark("Corpus setup");
const items = JSON.parse(execFileSync(process.execPath, ["tools/run-python.mjs", "tests/analyze_corpus.py"], {
    input: JSON.stringify(corpus), encoding: "utf8"
}));
mark("Python and Sudachi corpus");
globalThis.fetch = async () => Response.json({ items });
const client = await import("../dist/esm/japanese/backend-analysis.js");
await client.prefetchJapaneseAnalysis(corpus);

const context = Object.assign({}, ...await Promise.all([
    "highlighter/anki-highlighter", "highlighter/word-status-store", "highlighter/anki-match-model", "subtitles/comprehension-level"
].map(name => import('../dist/esm/' + name + '.js'))));
mark("Frontend imports and prefetch");
// A complete Sudachi result is not sufficient until both status indexes are loaded.
const readinessText = "買わなかった";
assert.equal(context.ankiSubtitleHighlighter.canAnalyze(readinessText), false);
context.knownAnkiWordsLoadedState.value = true;
assert.equal(context.ankiSubtitleHighlighter.canAnalyze(readinessText), false);
context.knownBasicWordsLoadedState.value = true;
assert.equal(context.ankiSubtitleHighlighter.canAnalyze(readinessText), true);
context.knownAnkiWordsLoadedState.value = false;
context.knownBasicWordsLoadedState.value = false;

const { tokenizeJapaneseTextSync } = await import("../dist/esm/japanese/japanese-tokenizer.js");
for (const { text, tokens, spans, statuses, result } of items) {
    const reference = context.buildLexicalHighlightSpans(tokens.map(unit => ({ ...unit, conjugation: unit.pos[5] })));
    assert.deepEqual(spans.map(({ candidates, ...span }) => span), reference, text);
    const words = new Map(Object.entries(statuses).map(([key, status]) => [key, { status }]));
    const matches = context.findLexicalMatches({ spans: reference }, words);
    assert.deepEqual(result.highlights, context.selectLexicalHighlights(matches), text);
    assert.deepEqual(result.learned, [...context.learnedIndices(matches)].sort((a, b) => a - b), text);
}

mark("Backend/frontend parity assertions");
const { createKnownBasicActions } = await import("../dist/esm/player/known-basic-actions.js");
const known = createKnownBasicActions({ tokenize: async text => client.getJapaneseAnalysisSync(text).tokens });
for (const [text, expected] of [
    ["食べた", "食べる"], ["買わなかった", "買う"], ["食べてしまった", "食べる"],
    ["食べさせられた", "食べる"], ["雨が降りそうだ", "雨が降りそうだ"], ["気をつけた", "気をつけた"]
]) assert.equal(await known.dictionaryForm(text), expected, text);

mark("Dictionary form checks");
function resetKnownWords(...words) {
    context.clearRuntimeWordStatuses();

    for (const word of words) {
        context.addRuntimeKnownBasicWord(word);
    }
}

function resetAnkiWords(status, ...words) {
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(words, status);
}

function matchedTexts(text) {
    return Array.from(context.findAnkiMatchesInText(text), (match) => text.slice(match.start, match.end));
}

{
    const text = "南極まで来て　足手まといは嫌でしょ";
    resetKnownWords("足手まとい");

    assert.deepEqual(matchedTexts(text), ["足手まとい"]);
}

{
    const text = "買わなかった";
    resetKnownWords("買う");

    assert.deepEqual(matchedTexts(text), ["買わなかった"]);
}

{
    const text = "足手まとい";
    resetKnownWords("足", "手まとい", "足手まとい");

    assert.deepEqual(matchedTexts(text), ["足手まとい"]);
}

{
    assert.equal(context.isKanjiContainingToken("\u3053\u308c"), false);
    assert.equal(context.isKanjiContainingToken("\u3059\u308b"), false);
    assert.equal(context.isKanjiContainingToken("\u898b\u308b"), true);
    assert.equal(context.isKanjiContainingToken("\u5b66\u6821"), true);
}

{
    const text = "\u3053\u308c\u306f\u898b\u308b\u3057\u5b66\u6821\u3067\u52c9\u5f37\u3059\u308b";
    resetKnownWords("\u898b\u308b");

    assert.equal(context.getUnknownKanjiTokenCountForText(text), 2);
    assert.equal(context.getSubtitleComprehensionLevel(text, {
        getUnknownKanjiTokenCount: context.getUnknownKanjiTokenCountForText
    }), "i+2");
}

{
    const text = "\u9811\u4e08\u306a\u3082\u306e\u3067\u3059\u306d";

    resetAnkiWords("new", "\u9811\u4e08");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 1);

    resetAnkiWords("mature", "\u9811\u4e08");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 0);
}

{
    assert.equal(context.getSubtitleComprehensionLevelFromUnknownCount(5), "i+5+");
    assert.equal(context.getSubtitleComprehensionLevelFromUnknownCount(9), "i+5+");
}



{
    const text = "これが夢だ。いつだったろう。";
    resetKnownWords("これ", "いつ", "が");
    assert.deepEqual(matchedTexts(text), ["これ", "いつ"]);
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");

    assert.deepEqual(matchedTexts(text), ["これ", "いつ"]);
    const diagnostic = context.diagnoseSubtitleVocabulary(text, { includeKanaWords: true });
    assert.equal(diagnostic.source, "sudachi");
    for (const word of ["これ", "いつ"]) {
        assert.equal(diagnostic.units.find(unit => unit.surface === word)?.countReason, "nominal_function");
    }
}

for (const text of ["ありがとう", "本当にありがとうございます"]) {
    resetKnownWords("とう");
    assert.deepEqual(matchedTexts(text), []);
    resetKnownWords("とう", "ありがとう");
    assert.deepEqual(matchedTexts(text), ["ありがとう"]);
}

{
    const text = "ありがとう！とう";
    resetKnownWords("とう");
    assert.deepEqual(matchedTexts(text), ["とう"]);
}

{
    const text = "南極まで来て　足手まといは嫌でしょ";
    resetKnownWords("足手まとい");
    assert.deepEqual(matchedTexts(text), ["足手まとい"]);
}


for (const [text, known, matches] of [
    ["食べてしまった。", "しまう", ["しまった"]],
    ["食べてしまった。", "食べる", ["食べてしまった"]],
    ["読めば分かる。", "読む", ["読めば"]],
    ["机を並べた。", "並ぶ", []],
    ["ひもが切れた。", "切る", []],
    ["ねこがいる。", "ネコ", ["ねこ"]],
    ["ニンジンが嫌いだ。", "にんじん", ["ニンジン"]],
    ["サーバが落ちた。", "サーバー", ["サーバ"]],
    ["ﾃﾚﾋﾞを見る。", "テレビ", ["ﾃﾚﾋﾞ"]],
    ["気をつけた。", "気をつける", ["気をつけた"]],
    ["お疲れ様でした。", "お疲れ様", ["お疲れ様"]],
    ["𠮟られた。😀叱られた。", "叱る", ["叱られた"]]
]) {
    resetKnownWords(known);
    assert.deepEqual(matchedTexts(text), matches, text);
    if (known === "しまう") assert.equal(context.getUnknownKanjiTokenCountForText(text), 1);
}

{
    const text = "𠮟られた。😀叱られた。";
    assert.ok(tokenizeJapaneseTextSync(text).every(({ start, end, surface_form }) =>
        text.slice(start, end) === surface_form
    ));
}

{
    const text = "コンピューターのプログラミングはチンプンカンプンだ。";
    resetKnownWords();
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 0);
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 3);
    const checkbox = document.getElementById("subtitleComprehensionCountKana");
    checkbox.checked = true;
    assert.equal(context.ankiSubtitleHighlighter.getUnknownKanjiTokenCount(text), 3);
    checkbox.checked = false;
}

for (const [input, expected] of [["ﾃﾚﾋﾞ", "てれび"], ["サーバー", "さーばー"], ["バレー", "ばれー"], ["バレ", "ばれ"], ["ニンジン", "にんじん"], ["ＡＢＣ", "ABC"]]) {
    assert.equal(context.normalizeHighlightWord(input), expected);
}

{
    const text = "😀ありがとう";
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");
    const attempts = [];
    globalThis.fetch = async (url, options) => {
        assert.match(url, /\/japanese\/analyze$/);
        attempts.push(JSON.parse(options.body).texts);
        return attempts.length === 1
            ? Response.json({ error: "Offline" }, { status: 503 })
            : Response.json({ items: [{
                text, tokens: [{ surface: "ありがとう", start: 2, end: 7, content: true }],
                spans: [{ start: 2, end: 7, candidates: ["ありがとう", "有り難う"] }]
            }] });
    };
    resetKnownWords("有り難う");
    await assert.rejects(prefetchJapaneseAnalysis([text]), /Offline/);
    assert.deepEqual(matchedTexts(text), []);
    await prefetchJapaneseAnalysis([text, text]);
    await prefetchJapaneseAnalysis([text]);
    assert.deepEqual(attempts, [[text], [text]]);
    assert.deepEqual(matchedTexts(text), ["ありがとう"]);
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0);
}



{
    const text = "あっ、食べて仕舞った。";
    resetKnownWords();
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 1);
    resetKnownWords("あっ", "食べる");
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0);
    resetKnownWords("仕舞う");
    assert.equal(context.getUnknownKanjiTokenCountForText("未解析"), null);
}

for (const [text, known, expectedMatches, unknown] of [
    ["今日は学校に行ったよ。", ["今日", "行く", "学校に"], ["今日", "行った"], 1],
    ["あっ、そうか。", ["あっ", "そう"], ["あっ", "そう"], 0],
    ["あっ、そうか。", ["そうか"], ["そうか"], 0],
    ["食べてしまった。", ["食べる", "しまう"], ["食べてしまった"], 0],
    ["そうなの？", ["の"], [], 1],
    ["気をつけた。", ["気をつける", "気"], ["気をつけた"], 0],
    ["足手まとい", ["足手まとい"], ["足手まとい"], 0],
    ["ありがとう", ["ありがとう", "とう"], ["ありがとう"], 0],
    ["食べさせられたくなかった", ["食べる"], ["食べさせられたくなかった"], 0],
    ["机を並べた", ["並ぶ"], [], 2],
    ["学校、学校。", [], [], 2],
    ["😀待ってください", ["待つ"], ["待ってください"], 0],
    ["本を仕舞った。", ["本"], ["本"], 1],
]) {
    resetKnownWords(...known);
    assert.deepEqual(matchedTexts(text), expectedMatches, text);
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), unknown, text);
}

{
    const text = "気をつけた。";
    for (const status of ["new", "learning", "young", "mature", "suspended"]) {
        resetKnownWords("気", "つける");
        context.updateRuntimeKnownAnkiWords(["気をつける"], status);
        assert.equal(context.findAnkiMatchesInText(text)[0]?.status, status, status);
        assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0, status);
    }
}

{
    const text = "猫が来た。";
    resetKnownWords("猫が来た");
    assert.deepEqual(matchedTexts(text), []);
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 2);
}

{
    const text = "食べてしまった。";
    resetKnownWords("食べて");
    context.updateRuntimeKnownAnkiWords(["食べる"], "new");
    assert.equal(context.findAnkiMatchesInText(text)[0]?.status, "new");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 1);
}

{
    mark("Matching regression cases");
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/lexical-sudachi.json", import.meta.url), "utf8"));
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");
    const { getLexicalAnalysis, findLexicalMatches, selectLexicalHighlights } =
        await import("../dist/esm/highlighter/lexical-matches.js");
    globalThis.fetch = async (_, { body }) => {
        const payload = JSON.parse(body);
        assert.equal(payload.includeEvidence, true);
        return Response.json({ items: fixture.filter(({text}) => payload.texts.includes(text)) });
    };

    for (const [index, words, expectedHighlights, unknown, roles] of [
        [0, ["食べる", "仕舞う"], [["食べる", "食べて仕舞った"]], 0, [["仕舞っ", "auxiliary"]]],
        [1, ["気", "気をつける"], [["気をつける", "気をつけた"]], 0, [["を", "particle"]]],
        [2, ["足手", "足手まとい"], [["足手まとい", "足手まとい"]], 0, []],
        [3, [], [], 2, []],
        [4, ["雨", "降る"], [["雨", "雨"], ["降る", "降り"]], 0, [["そう", "grammar"]]],
        [5, [], [], 1, [["こと", "grammar"], ["する", "auxiliary"]]],
        [6, [], [], 2, [["もの", "lexical"]]],
        [7, [], [], 3, [["もの", "grammar"]]],
        [8, [], [], 2, [["よう", "grammar"], ["する", "auxiliary"]]],
        [9, [], [], 1, [["ん", "particle"]]],
        [10, ["そうか", "ん"], [["ん", "ん"], ["そうか", "そうか"]], 0, [["ん", "interjection"]]],
        [11, [], [], 2, [["ない", "lexical"]]],
        [12, ["服"], [["服", "服"]], 1, [["仕舞う", "lexical"]]],
        [13, ["猫が来た"], [], 2, []],
        [14, ["猫が来て犬も来た", "来る"], [["来る", "来て"], ["来る", "来た"]], 2, []],
        [15, ["猫が来て犬も来た"], [], 4, []],
        [16, ["猫が来て犬も来た"], [], 4, []],
    ]) {
        const { text } = fixture[index];
        resetKnownWords(...words);
        {
            const source = "sudachi";
            await prefetchJapaneseAnalysis([text]);
            const diagnostic = context.diagnoseSubtitleVocabulary(text, { includeKanaWords: true });
            assert.equal(diagnostic.source, source, text);
            assert.equal(diagnostic.unknownCount, unknown, source + ": " + text);
            assert.deepEqual(diagnostic.highlights.map(({start, end, key}) => [key, text.slice(start, end)]),
                expectedHighlights, source + ": " + text);
            for (const [surface, role] of roles) {
                assert.equal(diagnostic.units.find((unit) => unit.surface === surface)?.role, role, source + ": " + text);
            }
            const matches = findLexicalMatches(getLexicalAnalysis(text));
            assert.deepEqual(selectLexicalHighlights([...matches].reverse()), selectLexicalHighlights(matches));
            if (index === 0) {
                const [match] = diagnostic.highlights;
                assert.equal(match.start, 2);
                assert.deepEqual(match.coveredUnitIndices.map((i) => diagnostic.units[i].lemma), ["食べる"]);
            }
        }
        if (index === 2) {
            const backend = context.diagnoseSubtitleVocabulary(text);
            assert.deepEqual(backend.units.map(({surface}) => surface), ["足手", "まとい"]);
        }
    }
}

{
    const text = "😀ありがとう。";
    resetKnownWords("有難う");
    assert.deepEqual(matchedTexts(text), []);
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");
    globalThis.fetch = async () => Response.json({ items: [{
        text, tokens: [{ surface: "ありがとう", start: 2, end: 7, role: "interjection",
            lemma: "ありがとう", normalized: "有り難う", variant: "有難う" }]
    }] });
    await prefetchJapaneseAnalysis([text]);
    assert.equal(context.diagnoseSubtitleVocabulary(text).highlights[0]?.kind, "variant");
    context.updateRuntimeKnownAnkiWords(["有り難う"], "new");
    const [match] = context.diagnoseSubtitleVocabulary(text).highlights;
    assert.equal(match.kind, "normalized");
    assert.equal(match.status, "new");
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0);
}

{
    const text = "料理した。";
    resetAnkiWords("new", "料理する");
    assert.deepEqual(matchedTexts(text), ["料理した"]);
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 1);
    context.updateRuntimeKnownAnkiWords(["料理する"], "mature");
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0);
}

{
    const text = "机の上に猫。";
    resetKnownWords("机", "上", "猫");
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");
    globalThis.fetch = async () => Response.json({ items: [{
        text, tokens: [{ surface: "猫", start: 4, end: 5, role: "lexical", lemma: "猫", pos: ["名詞"] }]
    }] });
    await prefetchJapaneseAnalysis([text]);
    assert.deepEqual(matchedTexts(text), [], "Incomplete analysis cannot confirm a highlight");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), null);
    assert.equal(context.diagnoseSubtitleVocabulary(text).state, "uncertain");
}

for (const [word, reading, other] of [["人気", "にんき", "ひとけ"], ["生物", "せいぶつ", "なまもの"]]) {
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords([word], "mature", { readingStatuses: { [other]: "mature" } });
    assert.deepEqual(matchedTexts(word), []);
    assert.equal(context.getUnknownKanjiTokenCountForText(word), 1);
    context.updateRuntimeKnownAnkiWords([word], "mature", { readingStatuses: { [other]: "mature", [reading]: "new" } });
    assert.equal(context.findAnkiMatchesInText(word)[0].status, "new");
    context.addRuntimeKnownBasicWord(word);
    assert.equal(context.getUnknownKanjiTokenCountForText(word), 0);
}

{
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["ますます"], "new", { readingStatuses: { "ますます": "new" } });
    context.updateRuntimeKnownAnkiWords(["益々"], "mature", { readingStatuses: { "ますます": "mature" } });
    context.updateRuntimeKnownAnkiWords(["縫いぐるみ"], "mature", { readingStatuses: { "ぬいぐるみ": "mature" } });
    for (const [text, key, surface] of [["ますます あいつらしいな→", "益々", "ますます"],
        ["ぬいぐるみとか？", "縫いぐるみ", "ぬいぐるみ"]]) {
        const [match] = context.findAnkiMatchesInText(text);
        assert.equal(match.key, key);
        assert.equal(match.status, "mature");
        assert.equal(text.slice(match.start, match.end), surface);
    }
    assert.equal(context.getUnknownKanjiTokenCountForText("ぬいぐるみとか？", { includeKanaWords: true }), 0);
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["ますます"], "new");
    context.updateRuntimeKnownAnkiWords(["益"], "mature", { readingStatuses: { "えき": "mature" } });
    assert.equal(context.findAnkiMatchesInText("ますます あいつらしいな→")[0].status, "new");
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["ぬいぐるみ"], "mature", { readingStatuses: { "ぬいぐるみ": "mature" } });
    assert.equal(context.findAnkiMatchesInText("縫いぐるみ")[0].status, "mature");
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["橋"], "mature", { readingStatuses: { "はし": "mature" } });
    assert.equal(context.findAnkiMatchesInText("橋を渡る")[0].status, "mature");
    assert.deepEqual(context.findAnkiMatchesInText("箸を使う"), [], "Same reading is not spelling equivalence");
    context.updateRuntimeKnownAnkiWords(["縫いぐるみ"], "mature", { readingStatuses: { "ぬいぐるま": "mature" } });
    assert.deepEqual(context.findAnkiMatchesInText("ぬいぐるみとか？"), [], "Alias must respect the card reading");
}

{
    context.clearRuntimeWordStatuses();
    for (const [word, reading] of [["ホテル", "ほてる"], ["タオル", "たおる"], ["ミス", "みす"],
        ["たまたま", "たまたま"], ["キス", "きす"], ["レンジ", "れんじ"], ["そろう", "そろう"]]) {
        context.updateRuntimeKnownAnkiWords([word], "mature", { readingStatuses: { [reading]: "mature" } });
    }
    context.addRuntimeKnownBasicWord("する");
    for (const text of ["火照る", "手折る", "御簾", "玉玉", "鱚", "櫺子", "疎漏", "掏る"]) {
        assert.deepEqual(context.findAnkiMatchesInText(text), [], `Kana folding must not create an alias: ${text}`);
    }
}

{
    context.clearRuntimeWordStatuses();
    for (const word of ["あげる", "上る", "乗る"]) context.addRuntimeKnownBasicWord(word);
    for (const word of ["抑える", "つかまる", "交代", "混ぜる"]) context.updateRuntimeKnownAnkiWords([word], "mature");
    for (const word of ["揚げる", "挙げる", "押さえる", "捕まる", "交替", "昇る", "載る", "交ぜる"]) {
        context.updateRuntimeKnownAnkiWords([word], "new");
        const [match] = context.findAnkiMatchesInText(word);
        assert.equal(match.key, word);
        assert.equal(match.status, "new", `Distinct kanji must retain their own status: ${word}`);
    }
}

{
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["そもそも"], "mature", { readingStatuses: { "そもそも": "mature" } });
    assert.deepEqual(context.findAnkiMatchesInText("抑へる"), [], "Unindexed spelling must not inherit fragment aliases");
    assert.equal(context.findAnkiMatchesInText("抑も")[0].status, "mature");
}

{
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["ごまかす"], "new", { readingStatuses: { "ごまかす": "new" } });
    context.updateRuntimeKnownAnkiWords(["誤魔化す"], "mature", { readingStatuses: { "ごまかす": "mature" } });
    for (const text of ["ごまかす", "誤魔化す", "胡麻化す", "ごまかした", "誤魔化した", "ごまかさない"]) {
        const [match] = context.findAnkiMatchesInText(text);
        assert.equal(match.key, "誤魔化す", text);
        assert.equal(match.status, "mature", text);
        assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0, text);
    }
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["ごまかす"], "mature", { readingStatuses: { "ごまかす": "mature" } });
    assert.equal(context.findAnkiMatchesInText("誤魔化した")[0].status, "mature");
    context.clearRuntimeWordStatuses();
    context.updateRuntimeKnownAnkiWords(["誤魔化す"], "mature", { readingStatuses: { "ごまかし": "mature" } });
    assert.deepEqual(context.findAnkiMatchesInText("ごまかした"), [], "The card reading must match the lemma");

    for (const [card, reading, text] of [["失敗る", "しくじる", "しくじる"],
        ["太々しい", "ふてぶてしい", "ふてぶてしい"], ["太々しい", "ふてぶてしい", "ふてぶてしかった"]]) {
        context.updateRuntimeKnownAnkiWords([card], "mature", { readingStatuses: { [reading]: "mature" } });
        assert.equal(context.findAnkiMatchesInText(text)[0].status, "mature");
    }
    context.updateRuntimeKnownAnkiWords(["賭ける"], "mature", { readingStatuses: { "かける": "mature" } });
    context.updateRuntimeKnownAnkiWords(["かざす"], "mature", { readingStatuses: { "かざす": "mature" } });
    context.updateRuntimeKnownAnkiWords(["凍れる"], "mature", { readingStatuses: { "しばれる": "mature" } });
    assert.deepEqual(context.findAnkiMatchesInText("掛ける"), []);
    assert.deepEqual(context.findAnkiMatchesInText("翳す"), []);
    assert.deepEqual(context.findAnkiMatchesInText("しばれる"), [], "Same written lemma can refer to multiple dictionary entries");
    assert.deepEqual(context.findAnkiMatchesInText("しばれた"), []);
}
mark("Remaining matching assertions");
console.log("Highlighter match tests passed");

dom.window.close();
mark("DOM teardown");
if (profiling) process.once("beforeExit", () => mark("Event loop drain"));
