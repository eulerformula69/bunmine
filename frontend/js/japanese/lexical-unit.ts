import type { JapaneseToken } from "../types/runtime-types.js";
export function getTokenStart(token: JapaneseToken): number {
    return token.start ?? Math.max(0, Number(token.word_position || 1) - 1);
}

export function getTokenEnd(token: JapaneseToken): number {
    return token.end ?? getTokenStart(token) + (token.surface_form || "").length;
}

export type LexicalRole = "lexical" | "particle" | "auxiliary" | "interjection"
    | "grammar" | "suffix" | "nominal_function" | "nonlexical" | "uncertain";

export interface LexicalUnit {
    surface: string;
    start: number;
    end: number;
    reading?: string;
    lemma?: string;
    normalized?: string;
    variant?: string;
    pos?: string[];
    role: LexicalRole;
    conjugation?: string;
}

const CONTENT_POS = new Set(["名詞", "動詞", "形容詞", "形状詞", "副詞", "連体詞"]);
const NOMINAL_FUNCTION = new Set(["数", "数詞", "助数詞", "代名詞"]);
const AUXILIARY_AFTER_CONNECTIVE = new Set([
    "しまう", "仕舞う", "ちゃう", "いる", "居る", "ある", "有る", "くれる", "呉れる",
    "もらう", "貰う", "くださる", "下さる", "おく", "置く", "みる", "見る",
    "いく", "行く", "くる", "来る", "あげる", "上げる", "やる", "遣る"
]);

function adjacent(left?: JapaneseToken, right?: JapaneseToken): boolean {
    return !!left && !!right && getTokenEnd(left) === getTokenStart(right);
}

function lightVerb(token?: JapaneseToken): boolean {
    return token?.pos === "動詞" && (token.basic_form === "する" || token.basic_form === "なる");
}

function nominalGrammar(token: JapaneseToken, previous?: JapaneseToken,
    following?: JapaneseToken, after?: JapaneseToken): LexicalRole | undefined {
    if (token.pos !== "名詞") return;
    if (token.pos_detail_1 === "接尾" && token.basic_form === "そう"
        && (previous?.pos === "動詞" || previous?.pos === "形容詞" || previous?.pos === "助動詞")) return "grammar";
    if (token.pos_detail_1 !== "非自立") return;
    const copula = following?.pos === "助動詞" && following.basic_form === "だ";
    if (token.basic_form === "ん" && previous?.conjugated_form && copula) return "particle";
    if (token.basic_form === "よう") return "grammar";
    if (token.basic_form === "こと" && previous?.pos === "動詞"
        && following?.surface_form === "に" && lightVerb(after)) return "grammar";
    if (token.basic_form === "もの" && previous?.pos === "助動詞"
        && previous.basic_form === "た" && copula) return "grammar";
}

function fallbackRole(token: JapaneseToken, previous: JapaneseToken | undefined,
    following: JapaneseToken | undefined, after: JapaneseToken | undefined,
    beforeRole: LexicalRole | undefined): LexicalRole {
    const { pos, pos_detail_1: detail, basic_form: lemma } = token;
    if (!pos) return "uncertain";
    if (pos === "助詞") {
        if (!previous && detail === "終助詞" && lemma === "ん") return "interjection";
        return "particle";
    }
    if (pos === "感動詞" || pos === "フィラー") return "interjection";
    const grammatical = nominalGrammar(token, previous, following, after);
    if (grammatical) return grammatical;
    if (pos === "助動詞" || (pos === "動詞" && detail === "非自立")) return "auxiliary";
    if (lightVerb(token) && previous?.surface_form === "に" && beforeRole === "grammar") return "auxiliary";
    if (detail === "接尾") return "suffix";
    if (previous && pos === "動詞") {
        if (previous.pos_detail_1 === "接続助詞" && /^[てで]$/u.test(previous.surface_form || "")
            && AUXILIARY_AFTER_CONNECTIVE.has(lemma || "")) return "auxiliary";
        if (previous.pos_detail_1 === "サ変接続" && lemma === "する") return "auxiliary";
    }
    if (pos === "代名詞" || NOMINAL_FUNCTION.has(detail || "")) return "nominal_function";
    return CONTENT_POS.has(pos) ? "lexical" : "nonlexical";
}

export function fallbackUnits(tokens: JapaneseToken[]): LexicalUnit[] {
    const units: LexicalUnit[] = [];
    for (const [index, token] of tokens.entries()) {
        const surface = token.surface_form || "";
        const previous = adjacent(tokens[index - 1], token) ? tokens[index - 1] : undefined;
        const beforeRole = adjacent(tokens[index - 2], previous) ? units[index - 2].role : undefined;
        const next = adjacent(token, tokens[index + 1]) ? tokens[index + 1] : undefined;
        const after = adjacent(next, tokens[index + 2]) ? tokens[index + 2] : undefined;
        const role = fallbackRole(token, previous, next, after, beforeRole);
        const clauseEnd = !next || getTokenEnd(token) !== getTokenStart(next) || next.pos === "記号";
        const detail = role === "particle" && clauseEnd && token.pos_detail_1?.split("／").includes("終助詞")
            ? "終助詞" : token.pos_detail_1 || "";
        units.push({
            surface, start: getTokenStart(token), end: getTokenEnd(token),
            lemma: token.basic_form && token.basic_form !== "*" ? token.basic_form : surface,
            pos: [token.pos || "", detail, token.pos_detail_2 || "", token.pos_detail_3 || ""],
            role, conjugation: String(token.conjugated_form || "")
        });
    }
    return units;
}

const JAPANESE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;

function containsJapanese(text: string): boolean {
    return JAPANESE.test(text.normalize("NFKC"));
}

export function isCompleteLexicalAnalysis(text: string, units: LexicalUnit[]): boolean {
    let end = 0;
    for (const unit of units) {
        if (unit.start < end || text.slice(unit.start, unit.end) !== unit.surface
            || (unit.start > end && containsJapanese(text.slice(end, unit.start)))
            || (unit.role === "uncertain" && containsJapanese(unit.surface))) return false;
        end = unit.end;
    }
    return end === text.length || !containsJapanese(text.slice(end));
}
