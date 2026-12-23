import { logger } from "../core/logger.js";
import { ApiPayload } from "../types/api.js";

import { state } from "./state.js";

import { saveSettingsLocal } from "./settings.js";

import { showToast } from "./notifications.js";

import { apiJson } from "../core/api.js";
import type { SubtitleComprehensionLevel } from "../subtitles/comprehension-level.js";

export interface PlayerSettings {
    language?: string;
    fontSize?: string;
    offsetStart?: string;
    offsetEnd?: string;
    audioVol?: string;
    playerVolume?: string;
    ankiUrl?: string;
    ankiNoteType?: string;
    deckName?: string;
    screenshotMode?: string;
	globalSubDelay?: string;
    sidebarWidth?: string;
	sentenceField?: string;
	sentenceFuriganaField?: string;
	pictureField?: string;
	audioField?: string;
    wordAudioField?: string;
	includeImageSubtitle?: boolean;
    imageSubtitleMode?: "all" | "timed";
	subtitleHighlightEnabled?: boolean;
	subtitleAnnotationsVisible?: boolean;
	highlightColorNew?: string;
	highlightColorLearning?: string;
	highlightColorYoung?: string;
	highlightColorMature?: string;
	highlightColorSuspended?: string;
	highlightColorUnknown?: string;
	highlightColorParticle?: string;
	highlightDeckNames?: string;
	highlightWordField?: string;
	ankiSentenceFields?: string;
	ankiHighlightAutoRefresh?: string;
	ankiHighlightAutoRefreshInterval?: string;
	subtitlesVisible?: boolean;
	subtitleComprehensionCountKana?: boolean;
	subtitleComprehensionMinimum?: SubtitleComprehensionLevel;
	// Legacy fields stay here only so old saved settings can migrate.
	showComprehensionI0?: boolean;
	showComprehensionI1?: boolean;
	showComprehensionI2?: boolean;
	showComprehensionI3?: boolean;
	showComprehensionI4?: boolean;
	showComprehensionI5Plus?: boolean;
    manualCardUpdateEnabled?: boolean;
    autoAttachNextCardEnabled?: boolean;
    removeCandidateAfterAddEnabled?: boolean;
    miningHintsEnabled?: boolean;
}

export interface SaveAnkiHighlightAutoRefreshResponse extends ApiPayload {
    error?: string;
}

export function getSettingsInput(id: string): HTMLInputElement {
    return document.getElementById(id) as HTMLInputElement;
}

export function getSettingsSelect(id: string): HTMLSelectElement {
    return document.getElementById(id) as HTMLSelectElement;
}

export function collectSettings(): PlayerSettings {
    const settings: PlayerSettings = {
        language: state.currentLang,
        fontSize: getSettingsInput("fontSizeRange").value,
        offsetStart: getSettingsInput("subOffsetStart").value,
        offsetEnd: getSettingsInput("subOffsetEnd").value,
        audioVol: getSettingsInput("audioVol").value,
        playerVolume: getSettingsInput("volume")?.value,
        ankiUrl: getSettingsInput("ankiUrl").value,
        ankiNoteType: getSettingsInput("ankiNoteType")?.value || "",
        deckName: getSettingsInput("deckName").value,
        screenshotMode: getSettingsSelect("screenshotMode").value,
		globalSubDelay: getSettingsInput("globalSubDelay").value,
        sidebarWidth: document.getElementById("sidebar")?.style.width,
		sentenceField: getSettingsInput("sentenceField").value,
		sentenceFuriganaField: getSettingsInput("sentenceFuriganaField").value,
		pictureField: getSettingsInput("pictureField").value,
		audioField: getSettingsInput("audioField").value,
        wordAudioField: getSettingsInput("wordAudioField").value,
		includeImageSubtitle: getSettingsInput("includeImageSubtitle").checked,
        imageSubtitleMode: getSettingsInput("imageSubtitleMode")?.value === "timed" ? "timed" : "all",
		subtitleHighlightEnabled: getSettingsInput("subtitleHighlightEnabled")?.checked ?? true,
		subtitleAnnotationsVisible: getSettingsInput("subtitleAnnotationsVisible")?.checked ?? true,
		highlightColorNew: getSettingsInput("highlightColorNew")?.value || "#ffcc66",
		highlightColorLearning: getSettingsInput("highlightColorLearning")?.value || "#66ccff",
		highlightColorYoung: getSettingsInput("highlightColorYoung")?.value || "#66ccff",
		highlightColorMature: getSettingsInput("highlightColorMature")?.value || "#88ff88",
		highlightColorSuspended: getSettingsInput("highlightColorSuspended")?.value || "#999999",
		highlightColorUnknown: getSettingsInput("highlightColorUnknown")?.value || "#ffffff",
		highlightColorParticle: getSettingsInput("highlightColorParticle")?.value || "#a0a0a0",
		highlightDeckNames: getSettingsInput("highlightDeckNames")?.value || "",
		highlightWordField: getSettingsInput("highlightWordField")?.value || "Word",
		ankiSentenceFields: getSettingsInput("ankiSentenceFields")?.value || "Sentence, Example, ExpressionSentence, Context",
		ankiHighlightAutoRefreshInterval: getSettingsSelect("ankiHighlightAutoRefreshInterval")?.value || "off",
		subtitlesVisible: getSettingsInput("subtitlesVisible")?.checked,
		subtitleComprehensionCountKana: getSettingsInput("subtitleComprehensionCountKana")?.checked ?? false,
		subtitleComprehensionMinimum: getSettingsInput("subtitleComprehensionMinimum")?.value as SubtitleComprehensionLevel,
        manualCardUpdateEnabled: getSettingsInput("manualCardUpdateEnabled")?.checked ?? true,
        autoAttachNextCardEnabled: getSettingsInput("autoAttachNextCardEnabled")?.checked ?? false,
        removeCandidateAfterAddEnabled: getSettingsInput("removeCandidateAfterAddEnabled")?.checked ?? false,
        miningHintsEnabled: getSettingsInput("miningHintsEnabled")?.checked ?? false

    };
    if (!getSettingsInput("volume")) delete settings.playerVolume;
    if (!document.getElementById("sidebar")) delete settings.sidebarWidth;
    if (!getSettingsInput("subtitlesVisible")) delete settings.subtitlesVisible;
    if (!document.getElementById("video")) delete settings.miningHintsEnabled;
    return settings;
}

export function saveSettings(): void {
    const settings = saveSettingsLocal({ silent: true });
    saveAnkiHighlightAutoRefreshSettings(settings).catch((err) => {
        logger.warn("Failed to save Anki highlight auto-refresh settings:", err);
        showToast?.(err?.message || String(err), "error", 6000);
    });
    showToast("Settings saved", "success");
}

export async function saveAnkiHighlightAutoRefreshSettings(settings: PlayerSettings): Promise<void> {

    const decks = String(settings.highlightDeckNames || "")
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
    const wordFields = String(settings.highlightWordField || "Word")
        .split(/[,\n]/)
        .map((item) => item.trim())
        .filter(Boolean);
    const sentenceFields = String(settings.ankiSentenceFields || "Sentence, Example, ExpressionSentence, Context")
        .split(/[,\n]/).map((item) => item.trim()).filter(Boolean);

    const { response, data } = await apiJson<SaveAnkiHighlightAutoRefreshResponse>("/known-anki-words/auto-refresh-settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            ankiUrl: settings.ankiUrl || "",
            decks,
            wordFields,
            sentenceFields,
            autoRefresh: settings.ankiHighlightAutoRefreshInterval || "off"
        })
    });

    if (!response.ok || data?.error) {
        throw new Error(data?.error || "Failed to save Anki highlight auto-refresh settings");
    }
}
