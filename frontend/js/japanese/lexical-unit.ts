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
    equivalents?: string[];
    equivalentReading?: string;
    pos?: string[];
    role: LexicalRole;
    conjugation?: string;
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
