import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { installDom } from "./dom-environment.mjs";
const dom = installDom();

import kuromoji from "kuromoji";

const tokenFixtures = new Map();
const context = Object.assign({}, ...await Promise.all([
    "highlighter/anki-highlighter", "highlighter/word-status-store", "highlighter/anki-match-model", "subtitles/comprehension-level"
].map(name => import('../dist/esm/' + name + '.js'))));
const { japaneseTokenizerInstanceState, tokenizeJapaneseTextSync } = await import("../dist/esm/japanese/japanese-tokenizer.js");
japaneseTokenizerInstanceState.value = { tokenize: text => tokenFixtures.get(text) ?? null };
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
    tokenFixtures.set(text, [
        { surface_form: "南極まで来て　", word_position: 1 },
        { surface_form: "足手まとい", word_position: 8 },
        { surface_form: "は嫌でしょ", word_position: 13 }
    ]);
    resetKnownWords("足手まとい");

    assert.deepEqual(matchedTexts(text), ["足手まとい"]);
}

{
    const text = "買わなかった";
    tokenFixtures.set(text, [
        { surface_form: "買わ", basic_form: "買う", pos: "動詞", word_position: 1 },
        { surface_form: "なかっ", basic_form: "ない", pos: "助動詞", word_position: 3 },
        { surface_form: "た", basic_form: "た", pos: "助動詞", word_position: 6 }
    ]);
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
    tokenFixtures.set(text, [
        { surface_form: "\u3053\u308c", basic_form: "\u3053\u308c", pos: "\u540d\u8a5e", word_position: 1 },
        { surface_form: "\u306f", basic_form: "\u306f", pos: "\u52a9\u8a5e", word_position: 3 },
        { surface_form: "\u898b\u308b", basic_form: "\u898b\u308b", pos: "\u52d5\u8a5e", word_position: 4 },
        { surface_form: "\u3057", basic_form: "\u3057", pos: "\u52a9\u8a5e", word_position: 6 },
        { surface_form: "\u5b66\u6821", basic_form: "\u5b66\u6821", pos: "\u540d\u8a5e", word_position: 7 },
        { surface_form: "\u3067", basic_form: "\u3067", pos: "\u52a9\u8a5e", word_position: 9 },
        { surface_form: "\u52c9\u5f37", basic_form: "\u52c9\u5f37", pos: "\u540d\u8a5e", word_position: 10 },
        { surface_form: "\u3059\u308b", basic_form: "\u3059\u308b", pos: "\u52d5\u8a5e", word_position: 12 }
    ]);
    resetKnownWords("\u898b\u308b");

    assert.equal(context.getUnknownKanjiTokenCountForText(text), 2);
    assert.equal(context.getSubtitleComprehensionLevel(text, {
        getUnknownKanjiTokenCount: context.getUnknownKanjiTokenCountForText
    }), "i+2");
}

{
    const text = "\u9811\u4e08\u306a\u3082\u306e\u3067\u3059\u306d";
    tokenFixtures.set(text, [
        { surface_form: "\u9811\u4e08", basic_form: "\u9811\u4e08", pos: "\u540d\u8a5e", word_position: 1 },
        { surface_form: "\u306a", basic_form: "\u306a", pos: "\u52a9\u8a5e", word_position: 3 },
        { surface_form: "\u3082\u306e", basic_form: "\u3082\u306e", pos: "\u540d\u8a5e", word_position: 4 },
        { surface_form: "\u3067\u3059", basic_form: "\u3067\u3059", pos: "\u52a9\u52d5\u8a5e", word_position: 6 },
        { surface_form: "\u306d", basic_form: "\u306d", pos: "\u52a9\u8a5e", word_position: 8 }
    ]);

    resetAnkiWords("new", "\u9811\u4e08");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 1);

    resetAnkiWords("mature", "\u9811\u4e08");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 0);
}

{
    assert.equal(context.getSubtitleComprehensionLevelFromUnknownCount(5), "i+5+");
    assert.equal(context.getSubtitleComprehensionLevelFromUnknownCount(9), "i+5+");
}

const tokenizer = await new Promise((resolve, reject) => {
    kuromoji.builder({ dicPath: fileURLToPath(new URL("../node_modules/kuromoji/dict/", import.meta.url)) })
        .build((error, result) => error ? reject(error) : resolve(result));
});

{
    const text = "これが夢だ。いつだったろう。";
    tokenFixtures.set(text, tokenizer.tokenize(text));
    resetKnownWords("これ", "いつ", "が");
    assert.deepEqual(matchedTexts(text), ["これ", "いつ"]);
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");
    const { fallbackUnits } = await import("../dist/esm/japanese/lexical-unit.js");
    const tokens = fallbackUnits(tokenFixtures.get(text)).map(unit =>
        ["これ", "いつ"].includes(unit.surface)
            ? { ...unit, pos: ["代名詞", "*"], role: "nominal_function" }
            : unit);
    globalThis.fetch = async () => Response.json({ items: [{ text, tokens }] });
    await prefetchJapaneseAnalysis([text]);
    assert.deepEqual(matchedTexts(text), ["これ", "いつ"]);
    const diagnostic = context.diagnoseSubtitleVocabulary(text, { includeKanaWords: true });
    assert.equal(diagnostic.source, "sudachi");
    for (const word of ["これ", "いつ"]) {
        assert.equal(diagnostic.units.find(unit => unit.surface === word)?.countReason, "nominal_function");
    }
}

for (const text of ["ありがとう", "本当にありがとうございます"]) {
    tokenFixtures.set(text, tokenizer.tokenize(text));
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
    tokenFixtures.set(text, tokenizer.tokenize(text));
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
    tokenFixtures.set(text, tokenizer.tokenize(text));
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
    tokenFixtures.set(text, tokenizer.tokenize(text));
    resetKnownWords();
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 0);
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 3);
    const checkbox = document.getElementById("subtitleComprehensionCountKana");
    checkbox.checked = true;
    assert.equal(context.ankiSubtitleHighlighter.getUnknownKanjiTokenCount(text), 3);
    checkbox.checked = false;
}

for (const [input, expected] of [["ﾃﾚﾋﾞ", "てれび"], ["サーバー", "さーば"], ["ニンジン", "にんじん"], ["ＡＢＣ", "ABC"]]) {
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
    tokenFixtures.set(text, tokenizer.tokenize(text));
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
    tokenFixtures.set(text, tokenizer.tokenize(text));
    resetKnownWords(...known);
    assert.deepEqual(matchedTexts(text), expectedMatches, text);
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), unknown, text);
}

{
    const text = "気をつけた。";
    tokenFixtures.set(text, tokenizer.tokenize(text));
    for (const status of ["new", "learning", "young", "mature", "suspended"]) {
        resetKnownWords("気", "つける");
        context.updateRuntimeKnownAnkiWords(["気をつける"], status);
        assert.equal(context.findAnkiMatchesInText(text)[0]?.status, status, status);
        assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0, status);
    }
}

{
    const text = "猫が来た。";
    tokenFixtures.set(text, tokenizer.tokenize(text));
    resetKnownWords("猫が来た");
    assert.deepEqual(matchedTexts(text), []);
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 2);
}

{
    const text = "食べてしまった。";
    tokenFixtures.set(text, tokenizer.tokenize(text));
    resetKnownWords("食べて");
    context.updateRuntimeKnownAnkiWords(["食べる"], "new");
    assert.equal(context.findAnkiMatchesInText(text)[0]?.status, "new");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 1);
}

{
    const fixture = JSON.parse(readFileSync(new URL("./fixtures/lexical-sudachi.json", import.meta.url), "utf8"));
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");
    const { getLexicalAnalysis, findLexicalMatches, selectLexicalHighlights } =
        await import("../dist/esm/highlighter/lexical-matches.js");
    globalThis.fetch = async (_, { body }) => {
        const payload = JSON.parse(body);
        assert.equal(payload.morphologyOnly, true);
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
        tokenFixtures.set(text, tokenizer.tokenize(text));
        resetKnownWords(...words);
        for (const source of ["kuromoji", "sudachi"]) {
            if (source === "sudachi") await prefetchJapaneseAnalysis([text]);
            const diagnostic = context.diagnoseSubtitleVocabulary(text, { includeKanaWords: true });
            assert.equal(diagnostic.source, source, text);
            // IPADIC uses 降りる here. Sudachi resolves the rain predicate to 降る.
            const rainFallback = index === 4 && source === "kuromoji";
            assert.equal(diagnostic.unknownCount, rainFallback ? 1 : unknown, source + ": " + text);
            assert.deepEqual(diagnostic.highlights.map(({start, end, key}) => [key, text.slice(start, end)]),
                rainFallback ? [["雨", "雨"]] : expectedHighlights, source + ": " + text);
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
            // The tokenizers disagree on the split, but both cover the entire compound.
            const backend = context.diagnoseSubtitleVocabulary(text);
            assert.deepEqual(backend.units.map(({surface}) => surface), ["足手", "まとい"]);
            assert.deepEqual(tokenFixtures.get(text).map(({surface_form}) => surface_form), ["足", "手", "まとい"]);
        }
    }
}

{
    const text = "😀ありがとう。";
    tokenFixtures.set(text, tokenizer.tokenize(text));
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
    tokenFixtures.set(text, tokenizer.tokenize(text));
    resetAnkiWords("new", "料理する");
    assert.deepEqual(matchedTexts(text), ["料理した"]);
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 1);
    context.updateRuntimeKnownAnkiWords(["料理する"], "mature");
    assert.equal(context.getUnknownKanjiTokenCountForText(text, { includeKanaWords: true }), 0);
}

{
    const text = "机の上に猫。";
    tokenFixtures.set(text, tokenizer.tokenize(text));
    resetKnownWords("机", "上", "猫");
    assert.equal(context.getUnknownKanjiTokenCountForText(text), 0);
    const { prefetchJapaneseAnalysis } = await import("../dist/esm/japanese/backend-analysis.js");
    globalThis.fetch = async () => Response.json({ items: [{
        text, tokens: [{ surface: "猫", start: 4, end: 5, role: "lexical", lemma: "猫", pos: ["名詞"] }]
    }] });
    await prefetchJapaneseAnalysis([text]);
    assert.deepEqual(matchedTexts(text), ["猫"]);
    assert.equal(context.getUnknownKanjiTokenCountForText(text), null);
    assert.equal(context.diagnoseSubtitleVocabulary(text).state, "uncertain");
}

console.log("Highlighter match tests passed");

dom.window.close();
