import { showActionToast } from "../core/notifications.js";
import type { LexicalUnit } from "../japanese/lexical-unit.js";
import { TranslationKey } from "../core/i18n.js";
import { logger } from "../core/logger.js";
import { ApiPayload } from "../types/api.js";

export interface KnownBasicActionsOptions {
    tokenize: (text: string) => Promise<LexicalUnit[]>;
    request: (path: string, options: RequestInit) => Promise<{ response: Response; data: ApiPayload }>;
    translate: (key: TranslationKey, params?: Record<string, unknown>) => string;
    toast: (message: string, kind?: string, duration?: number) => void;
    onUndo: () => Promise<void>;
    markMature: (word: string) => void;
    hideButton: () => void;
    clearSelection: () => void;
}

export function createKnownBasicActions(options: KnownBasicActionsOptions) {
    async function dictionaryForm(rawWord: unknown): Promise<string> {
        const selected = String(rawWord || "").trim();
        if (!selected) return "";

        try {
            const tokens = await options.tokenize(selected);
            if (!tokens.length) throw new Error("Missing Sudachi tokens");

            const meaningful = tokens.filter((token) => {
                const surface = String(token.surface || "").trim();
                const grammatical = ["particle", "auxiliary", "nonlexical", "grammar"].includes(token.role);
                return surface && !grammatical;
            });
            if (meaningful.length !== 1 || meaningful[0].pos?.[0] !== "動詞") {
                return selected;
            }

            const basic = String(meaningful[0].lemma || "").trim();
            if (!basic || basic === "*") throw new Error("Missing Sudachi verb lemma");
            return basic;
        } catch (error) {
            logger.warn("Known-basic dictionary form lookup failed:", error);
            throw error;
        }
    }

    async function addWord(word: unknown): Promise<void> {
        const originalWord = String(word || "").trim();
        let cleanWord: string;
        try {
            cleanWord = await dictionaryForm(originalWord);
        } catch (error) {
            options.toast(options.translate("toastKnownBasicAddFailed", {
                message: error instanceof Error ? error.message : String(error),
            }), "error", 6000);
            return;
        }
        if (!cleanWord) {
            options.toast(options.translate("toastNoWordSelected"), "error", 3000);
            return;
        }

        try {
            const { response, data } = await options.request("/known-basic-words/add", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ word: cleanWord }),
            });
            if (!response.ok || data.error) throw new Error(String(data.error || "Could not add word"));

            options.markMature(cleanWord);
            options.clearSelection();
            options.hideButton();
            if (data.added) {
                const label = originalWord && originalWord !== cleanWord
                    ? `${originalWord} → ${cleanWord}`
                    : cleanWord;
                const message = options.translate("knownAdded", { word: label });
                if (!data.undoToken) {
                    options.toast(message, "success", 3000);
                    return;
                }
                const undo = async () => {
                    try {
                        const result = await options.request("/known-basic-words/undo", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ word: cleanWord, undoToken: data.undoToken }),
                        });
                        if (!result.response.ok || result.data.error) throw new Error("Undo failed");
                        if (result.data.removed === false && result.data.known) {
                            options.toast(options.translate("knownUndoExpired"), "error", 5000);
                            return;
                        }
                        await options.onUndo();
                    } catch {
                        showActionToast(options.translate("knownUndoError"), actions, "error", 10000);
                    }
                };
                const actions = [{ label: options.translate("knownUndo"), onClick: undo }];
                showActionToast(message, actions, "success", 10000);
            } else {
                options.toast(options.translate("toastKnownBasicAlreadyExists", { word: cleanWord }), "info", 3000);
            }
        } catch (error) {
            logger.error("Known-basic add failed:", error);
            options.toast(options.translate("toastKnownBasicAddFailed", {
                message: error instanceof Error ? error.message : String(error),
            }), "error", 6000);
        }
    }

    return { dictionaryForm, addWord };
}
