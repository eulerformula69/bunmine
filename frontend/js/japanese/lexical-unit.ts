import type { JapaneseToken } from "../types/runtime-types.js";
export function getTokenStart(token: JapaneseToken): number {
    return token.start ?? Math.max(0, Number(token.word_position || 1) - 1);
}

export function getTokenEnd(token: JapaneseToken): number {
    return token.end ?? getTokenStart(token) + (token.surface_form || "").length;
}

export type LexicalRole = "lexical" | "particle" | "auxiliary" | "interjection"
    | "suffix" | "nominal_function" | "nonlexical" | "uncertain";

export interface LexicalUnit {
    surface: string;
    start: number;
    end: number;
    reading?: string;
    lemma?: string;
    normalized?: string;
    variant?: string;
    pos?: string[];
    role?: LexicalRole;
    content: boolean;
}

const CONTENT_POS = new Set(["名詞", "動詞", "形容詞", "形状詞", "副詞", "連体詞"]);
const NOMINAL_FUNCTION = new Set(["数", "数詞", "助数詞", "代名詞"]);
const AUXILIARY_AFTER_CONNECTIVE = new Set([
    "しまう", "仕舞う", "ちゃう", "いる", "居る", "ある", "有る", "くれる", "呉れる",
    "もらう", "貰う", "くださる", "下さる", "おく", "置く", "みる", "見る",
    "いく", "行く", "くる", "来る", "あげる", "上げる", "やる", "遣る"
]);

export function fallbackRole(token: JapaneseToken, previous?: JapaneseToken): LexicalRole {
    const { pos, pos_detail_1: detail, basic_form: lemma } = token;
    if (!pos) return "uncertain";
    if (pos === "助詞") return "particle";
    if (pos === "感動詞") return "interjection";
    if (pos === "助動詞" || detail === "非自立") return "auxiliary";
    if (detail === "接尾") return "suffix";
    if (previous && getTokenEnd(previous) === getTokenStart(token) && pos === "動詞") {
        if (previous.pos_detail_1 === "接続助詞" && /^[てで]$/u.test(previous.surface_form || "")
            && AUXILIARY_AFTER_CONNECTIVE.has(lemma || "")) return "auxiliary";
        if (previous.pos_detail_1 === "サ変接続" && lemma === "する") return "auxiliary";
    }
    if (NOMINAL_FUNCTION.has(detail || "")) return "nominal_function";
    return CONTENT_POS.has(pos) ? "lexical" : "nonlexical";
}

export function fallbackUnits(tokens: JapaneseToken[]): LexicalUnit[] {
    return tokens.map((token, index) => {
        const surface = token.surface_form || "";
        const role = fallbackRole(token, tokens[index - 1]);
        const next = tokens[index + 1];
        const clauseEnd = !next || getTokenEnd(token) !== getTokenStart(next) || next.pos === "記号";
        const detail = role === "particle" && clauseEnd && token.pos_detail_1?.split("／").includes("終助詞")
            ? "終助詞" : token.pos_detail_1 || "";
        return {
            surface, start: getTokenStart(token), end: getTokenEnd(token),
            lemma: token.basic_form && token.basic_form !== "*" ? token.basic_form : surface,
            pos: [token.pos || "", detail],
            role, content: role === "lexical"
        };
    });
}
