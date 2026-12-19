import { JapaneseToken } from "../types/runtime-types.js";

import { SubtitleSearchMatch } from "../core/state.js";

import { RuntimeSubtitleCue } from "./model.js";
import { getSubtitleDisplayText } from "./display-text.js";

export type SubtitleTokenizer = (text: string) => JapaneseToken[] | null;

export interface SubtitleWordSearchMatch extends SubtitleSearchMatch {
    type: "word";
    query: string;
}

export interface SubtitleTimeSearchMatch extends SubtitleSearchMatch {
    type: "time";
    query: "";
    seconds: number;
}

export type SubtitleSearchResult = SubtitleWordSearchMatch | SubtitleTimeSearchMatch;

export function katakanaToHiraganaSearchText(text: string): string {
    return String(text || "").replace(/[\u30a1-\u30f6]/g, (ch) =>
        String.fromCharCode(ch.charCodeAt(0) - 0x60)
    );
}

export const subtitleKanaRomajiMap: Record<string, string> = {
    "きゃ": "kya", "きゅ": "kyu", "きょ": "kyo",
    "しゃ": "sha", "しゅ": "shu", "しょ": "sho",
    "ちゃ": "cha", "ちゅ": "chu", "ちょ": "cho",
    "にゃ": "nya", "にゅ": "nyu", "にょ": "nyo",
    "ひゃ": "hya", "ひゅ": "hyu", "ひょ": "hyo",
    "みゃ": "mya", "みゅ": "myu", "みょ": "myo",
    "りゃ": "rya", "りゅ": "ryu", "りょ": "ryo",
    "ぎゃ": "gya", "ぎゅ": "gyu", "ぎょ": "gyo",
    "じゃ": "ja", "じゅ": "ju", "じょ": "jo",
    "びゃ": "bya", "びゅ": "byu", "びょ": "byo",
    "ぴゃ": "pya", "ぴゅ": "pyu", "ぴょ": "pyo",
    "あ": "a", "い": "i", "う": "u", "え": "e", "お": "o",
    "か": "ka", "き": "ki", "く": "ku", "け": "ke", "こ": "ko",
    "さ": "sa", "し": "shi", "す": "su", "せ": "se", "そ": "so",
    "た": "ta", "ち": "chi", "つ": "tsu", "て": "te", "と": "to",
    "な": "na", "に": "ni", "ぬ": "nu", "ね": "ne", "の": "no",
    "ん": "n", "は": "ha", "ひ": "hi", "ふ": "fu", "へ": "he", "ほ": "ho",
    "ま": "ma", "み": "mi", "む": "mu", "め": "me", "も": "mo",
    "や": "ya", "ゆ": "yu", "よ": "yo",
    "ら": "ra", "り": "ri", "る": "ru", "れ": "re", "ろ": "ro",
    "わ": "wa", "を": "wo",
    "が": "ga", "ぎ": "gi", "ぐ": "gu", "げ": "ge", "ご": "go",
    "ざ": "za", "じ": "ji", "ず": "zu", "ぜ": "ze", "ぞ": "zo",
    "だ": "da", "ぢ": "ji", "づ": "zu", "で": "de", "ど": "do",
    "ば": "ba", "び": "bi", "ぶ": "bu", "べ": "be", "ぼ": "bo",
    "ぱ": "pa", "ぴ": "pi", "ぷ": "pu", "ぺ": "pe", "ぽ": "po"
};

export function kanaToRomajiSearchText(text: string): string {
    const hira = katakanaToHiraganaSearchText(text);
    let out = "";

    for (let i = 0; i < hira.length; i += 1) {
        const pair = hira.slice(i, i + 2);

        if (hira[i] === "っ") {
            const next = subtitleKanaRomajiMap[hira.slice(i + 1, i + 3)] || subtitleKanaRomajiMap[hira[i + 1]] || "";
            out += next[0] || "";
            continue;
        }

        if (subtitleKanaRomajiMap[pair]) {
            out += subtitleKanaRomajiMap[pair];
            i += 1;
            continue;
        }

        out += subtitleKanaRomajiMap[hira[i]] || hira[i];
    }

    return out;
}

export function normalizeSubtitleSearchText(value: string): string {
    return kanaToRomajiSearchText(katakanaToHiraganaSearchText(String(value || "").toLowerCase()));
}

export function getSubtitleTokenSurface(token: JapaneseToken): string {
    return String(token.surface_form || token.surface || token.word || "");
}

export function getSubtitleTokenReading(token: JapaneseToken): string {
    return String(token.reading || token.pronunciation || "");
}

const indexedForms = new WeakMap<JapaneseToken, string[]>();

function searchForms(token: JapaneseToken) {
    const cached = indexedForms.get(token);
    if (cached) return cached;
    const kana = katakanaToHiraganaSearchText(getSubtitleTokenReading(token));
    const forms = [getSubtitleTokenSurface(token), token.basic_form, kana, kanaToRomajiSearchText(kana)]
        .map(value => value?.toLowerCase() || "").filter(Boolean);
    indexedForms.set(token, forms);
    return forms;
}

export function findSubtitleTextMatchesInCues(
    cues: RuntimeSubtitleCue[],
    query: string,
    tokenize: SubtitleTokenizer
): SubtitleWordSearchMatch[] {
    const cleanQuery = String(query || "").trim();
    if (!cleanQuery) return [];

    const qRaw = cleanQuery.toLowerCase();
    const qKanaRomaji = normalizeSubtitleSearchText(cleanQuery);
    const matches: SubtitleWordSearchMatch[] = [];

    cues.forEach((sub, subtitleIndex) => {
        const text = getSubtitleDisplayText(sub.text);
        const tokens = tokenize(text) || [];
        const firstMatch = matches.length;
        let cursor = 0;

        tokens.forEach((token) => {
            const surface = getSubtitleTokenSurface(token);
            if (!surface) return;

            const start = text.indexOf(surface, cursor);
            if (start === -1) return;

            const end = start + surface.length;
            cursor = end;

            if (searchForms(token).some(form => form.includes(qRaw) || (qKanaRomaji && form.includes(qKanaRomaji)))) {
                matches.push({
                    type: "word",
                    subtitleIndex,
                    start,
                    end,
                    query: cleanQuery
                });
            }
        });

        const raw = text.toLowerCase();
        for (let start = raw.indexOf(qRaw); start >= 0; start = raw.indexOf(qRaw, start + qRaw.length)) {
            const end = start + qRaw.length;
            if (matches.slice(firstMatch).some(match => match.start <= start && match.end >= end)) continue;
            matches.push({ type: "word", subtitleIndex, start, end, query: cleanQuery });
        }
    });

    return matches.sort((a, b) => a.subtitleIndex - b.subtitleIndex || a.start - b.start);
}

export function getSubtitleSearchHaystackForText(text: string, tokenize: SubtitleTokenizer): string {
    const raw = String(text || "").toLowerCase();
    const tokens = tokenize(text) || [];
    const readings = tokens
        .map((token) => token.reading || token.pronunciation || "")
        .filter(Boolean)
        .join("");
    const kana = katakanaToHiraganaSearchText(String(readings));
    const romaji = kanaToRomajiSearchText(kana);

    const lemmas = tokens.map(token => token.basic_form).filter(Boolean).join(" ");
    return `${raw} ${kana} ${romaji} ${lemmas}`.trimEnd().toLowerCase();
}

export function parseSubtitleSearchTime(value: string): number | null {
    const raw = String(value || "").trim();

    if (!raw) return null;

    if (/^\d+(\.\d+)?$/.test(raw)) {
        return Number(raw);
    }

    const parts = raw.split(":").map(Number);

    if (parts.some((part) => Number.isNaN(part))) return null;

    if (parts.length === 2) {
        return parts[0] * 60 + parts[1];
    }

    if (parts.length === 3) {
        return parts[0] * 3600 + parts[1] * 60 + parts[2];
    }

    return null;
}

export function findSubtitleIndexByTime(cues: RuntimeSubtitleCue[], seconds: number, delaySeconds: number): number {
    if (!Number.isFinite(seconds)) return -1;

    const exactIndex = cues.findIndex((sub) => {
        return seconds >= sub.start + delaySeconds && seconds <= sub.end + delaySeconds;
    });

    if (exactIndex !== -1) return exactIndex;

    let bestIndex = -1;
    let bestDistance = Infinity;

    cues.forEach((sub, index) => {
        const distance = Math.abs((sub.start + delaySeconds) - seconds);

        if (distance < bestDistance) {
            bestDistance = distance;
            bestIndex = index;
        }
    });

    return bestIndex;
}

export function buildSubtitleTimeSearchMatches(
    cues: RuntimeSubtitleCue[],
    seconds: number,
    delaySeconds: number
): SubtitleTimeSearchMatch[] {
    const subtitleIndex = findSubtitleIndexByTime(cues, seconds, delaySeconds);

    if (subtitleIndex < 0) return [];

    return [{
        type: "time",
        subtitleIndex,
        start: 0,
        end: 0,
        query: "",
        seconds
    }];
}
