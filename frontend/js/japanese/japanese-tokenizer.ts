import { logger } from "../core/logger.js";
import { JapaneseToken, JapaneseTokenizer } from "../types/runtime-types.js";

export const japaneseTokenizerPromiseState = { value: null as Promise<JapaneseTokenizer> | null };

export const japaneseTokenizerInstanceState = { value: null as JapaneseTokenizer | null };

export function getJapaneseTokenizer() {
    if (japaneseTokenizerPromiseState.value) {
        return japaneseTokenizerPromiseState.value;
    }

    japaneseTokenizerPromiseState.value = new Promise<JapaneseTokenizer>((resolve, reject) => {
        if (!window.kuromoji) {
            reject(new Error("kuromoji.js is not loaded"));
            return;
        }

        window.kuromoji.builder({
            dicPath: "/libs/kuromoji/dict/"
        }).build((err, tokenizer) => {
            if (err) {
                reject(err);
                return;
            }

            japaneseTokenizerInstanceState.value = tokenizer;
            logger.info("Japanese tokenizer loaded");
            resolve(tokenizer);
        });
    });

    return japaneseTokenizerPromiseState.value;
}

export function withTokenOffsets(tokens: JapaneseToken[], text: string): JapaneseToken[] {
    let cursor = 0;
    return tokens.map((token) => {
        const surface = token.surface_form || "";
        const start = text.indexOf(surface, cursor);
        if (start < 0) return token;
        cursor = start + surface.length;
        return { ...token, start, end: cursor };
    });
}

export async function tokenizeJapaneseText(text: string) {
    const source = String(text || "");
    const tokenizer = await getJapaneseTokenizer();
    return withTokenOffsets(tokenizer.tokenize(source), source);
}

export function tokenizeJapaneseTextSync(text: string) {
    const source = String(text || "");
    const tokens = japaneseTokenizerInstanceState.value?.tokenize(source);
    return tokens ? withTokenOffsets(tokens, source) : null;
}
