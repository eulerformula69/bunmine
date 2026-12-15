import { attachReadings } from "./readings.js";
import { t } from "../core/translate.js";
import type { TranslationKey } from "../core/i18n.js";
import type { diagnoseSubtitleVocabulary } from "../highlighter/anki-highlighter.js";
import type { LexicalMatch } from "../highlighter/lexical-matches.js";
import { RuntimeSubtitleCue } from "./model.js";
import { SubtitleComprehensionLevel } from "./comprehension-level.js";
import { AnkiWordStatus } from "../highlighter/word-status-store.js";
import { SubtitleHighlightStatus, SubtitleHighlightStatusSetting } from "../highlighter/subtitles-highlighter.js";
import { SubtitleOverlayHighlighter, SubtitleOverlayOptions } from "./overlay-types.js";
import { getActiveSubtitleEntries,getActiveSubtitles,getPrimarySubtitleIndex,selectPrimarySubtitle } from "./timing.js";

import { getSubtitleComprehensionLevel,shouldShowSubtitleForComprehensionLevel } from "./comprehension-level.js";
import { resolveSubtitleEntry, type SubtitleFrameEntry } from "./render-model.js";

// overlay rendering

export function clearSubtitleOverlay(overlayEl: HTMLElement | null) {
    if (!overlayEl) return;
    overlayEl.textContent = "";
}

type VocabularyDiagnosis = ReturnType<typeof diagnoseSubtitleVocabulary>;
const reasonKeys: Record<string, TranslationKey> = {
    learned: "comprehensionLearned", unknown: "comprehensionUnknown",
    "kana-disabled": "comprehensionKanaExcluded",
    "outside-japanese-word-policy": "comprehensionOutsidePolicy",
    particle: "comprehensionParticle", auxiliary: "comprehensionAuxiliary",
    interjection: "comprehensionInterjection", grammar: "comprehensionGrammar",
    suffix: "comprehensionSuffix", nominal_function: "comprehensionNominal",
    speaker: "comprehensionSpeaker", person_name: "comprehensionPersonName",
    nonlexical: "comprehensionNonlexical", uncertain: "comprehensionUncertain"
};
const statusKeys: Record<SubtitleHighlightStatus, TranslationKey> = {
    mature: "highlightStatusMature", young: "highlightStatusYoung",
    learning: "highlightStatusLearning", new: "highlightStatusNew",
    suspended: "highlightStatusSuspended", unknown: "highlightStatusUnknown", particle: "highlightStatusParticle"
};
function renderComprehensionDetails(panel: HTMLElement, diagnosis: VocabularyDiagnosis, highlighter: SubtitleOverlayHighlighter | null) {
    panel.textContent = "";
    if (diagnosis.state !== "complete") return;
    const heading = document.createElement("div");
    heading.className = "comprehension-details-heading";
    heading.textContent = t("comprehensionDetails", { count: diagnosis.unknownCount });
    panel.appendChild(heading);
    for (const unit of diagnosis.units) {
        if (unit.role === "nonlexical" || !/[\p{L}\p{N}]/u.test(unit.surface)) continue;
        const row = document.createElement("div");
        row.className = "comprehension-details-row";
        const word = document.createElement("span");
        word.textContent = unit.surface;
        const lemma = document.createElement("small");
        if (unit.lemma && unit.lemma !== unit.surface) lemma.textContent = unit.lemma;
        word.appendChild(lemma);
        const covering: LexicalMatch[] = diagnosis.coverage.filter((candidate: LexicalMatch) => candidate.coveredUnitIndices.includes(unit.index));
        const learned: LexicalMatch | undefined = covering.find(candidate => candidate.status === "mature" || candidate.status === "young");
        const match: LexicalMatch | undefined = learned ?? covering[0] ?? diagnosis.matches.find((candidate: LexicalMatch) => candidate.first <= unit.index && candidate.last >= unit.index);
        const status: SubtitleHighlightStatus = (unit.role === "particle" || unit.role === "auxiliary" || unit.countReason === "speaker" || unit.countReason === "person_name") ? "particle" : match?.status ?? "unknown";
        const color = highlighter?.statusSettings?.[status]?.color;
        if (color) word.style.color = color;
        const category = document.createElement("span");
        category.textContent = t(statusKeys[status]);
        const reason = document.createElement("small");
        reason.textContent = t(reasonKeys[unit.countReason] ?? "comprehensionUncertain");
        category.appendChild(reason);
        const contribution = document.createElement("span");
        contribution.textContent = unit.countReason === "unknown" ? "+1" : unit.countReason === "learned" ? "0" : "—";
        row.appendChild(word);
        row.appendChild(category);
        row.appendChild(contribution);
        panel.appendChild(row);
    }
}

export function updateSubtitleComprehensionBadge(level: SubtitleComprehensionLevel | null,
    diagnosis?: VocabularyDiagnosis, highlighter: SubtitleOverlayHighlighter | null = null) {
    const badge = document.getElementById("comprehensionLevelBadge");

    if (!badge) return;

    if (!level) {
        badge.textContent = "";
        badge.classList.add("hidden");
        return;
    }

    badge.classList.remove("hidden");
    if (diagnosis?.state !== "complete") {
        badge.textContent = level;
        badge.removeAttribute("tabindex");
        return;
    }
    let label = badge.querySelector<HTMLElement>(".comprehension-details-label");
    let panel = badge.querySelector<HTMLElement>(".comprehension-details");
    if (!label || !panel) {
        badge.textContent = "";
        label = document.createElement("span");
        label.className = "comprehension-details-label";
        panel = document.createElement("div");
        panel.className = "comprehension-details";
        panel.addEventListener("click", event => event.stopPropagation());
        badge.appendChild(label);
        badge.appendChild(panel);
    }
    badge.setAttribute("tabindex", "0");
    label.textContent = level;
    renderComprehensionDetails(panel, diagnosis, highlighter);
}

export function getSubtitleStatusSettings(highlighter: SubtitleOverlayHighlighter | null, status: SubtitleHighlightStatus) {
    if (!highlighter || !highlighter.statusSettings) return null;
    return highlighter.statusSettings[status] || null;
}

export function appendPlainSubtitleText(overlayEl: HTMLElement, text: string) {
    overlayEl.textContent = text || "";
}

export function appendHighlightedToken(overlayEl: HTMLElement, token: string, status: SubtitleHighlightStatus, settings: SubtitleHighlightStatusSetting | null) {
    const span = document.createElement("span");
    span.className = `subtitle-word subtitle-word-${status || "unknown"}`;
    span.textContent = token;

    if (settings?.color) {
        span.style.color = settings.color;
    }

    overlayEl.appendChild(span);
}

export function tokenizeSubtitleForHighlighting(text: string) {
    return String(text || "").match(/(\s+|[^\s]+)/g) || [];
}

export function renderHighlightedSubtitleOverlay(overlayEl: HTMLElement, text: string, highlighter: SubtitleOverlayHighlighter) {
    if (typeof highlighter.findMatchesInText === "function") {
        renderMatchedSubtitleOverlay(overlayEl, text, highlighter);
        return;
    }

    const tokens = tokenizeSubtitleForHighlighting(text);

    for (const token of tokens) {
        const isWhitespace = /^\s+$/.test(token);

        if (isWhitespace) {
            overlayEl.appendChild(document.createTextNode(token));
            continue;
        }

        const status = highlighter.getStatusForTextToken?.(token) || "unknown";
        const settings = getSubtitleStatusSettings(highlighter, status);

        if (!settings || settings.enabled === false) {
            overlayEl.appendChild(document.createTextNode(token));
            continue;
        }

        appendHighlightedToken(overlayEl, token, status, settings);
    }
}

export function renderMatchedSubtitleOverlay(overlayEl: HTMLElement, text: string, highlighter: SubtitleOverlayHighlighter) {
    const words = highlighter.findMatchesInText?.(text) || [];
    const particles = highlighter.findParticleSpans?.(text) || [];
    // Symbols are neutral even when morphological analysis is unavailable.
    for (const match of text.matchAll(/[^\p{L}\p{N}\p{M}\s]+/gu)) {
        const start = match.index!;
        const end = start + match[0].length;
        if (!particles.some(span => span.start < end && span.end > start)) particles.push({ start, end });
    }
    particles.sort((a, b) => a.start - b.start);
    // Preserve known expression colors except at actual particle boundaries.
    const matches: { start: number; end: number; status: SubtitleHighlightStatus }[] = [];
    for (const word of words) {
        let start = word.start;
        for (const particle of particles) {
            if (particle.end <= start || particle.start >= word.end) continue;
            if (particle.start > start) matches.push({ ...word, start, end: particle.start });
            start = Math.max(start, particle.end);
        }
        if (start < word.end) matches.push({ ...word, start });
    }
    matches.push(...particles.map(({ start, end }) => ({ start, end, status: "particle" as const })));
    matches.sort((a, b) => a.start - b.start);

    if (!matches.length) {
        appendPlainSubtitleText(overlayEl, text);
        return;
    }

    let cursor = 0;

    for (const match of matches) {
        if (match.start < cursor) continue;

        if (match.start > cursor) {
            overlayEl.appendChild(
                document.createTextNode(text.slice(cursor, match.start))
            );
        }

        const matchedText = text.slice(match.start, match.end);
        const settings = getSubtitleStatusSettings(highlighter, match.status);

        if (!settings || settings.enabled === false) {
            overlayEl.appendChild(document.createTextNode(matchedText));
        } else {
            appendHighlightedToken(
                overlayEl,
                matchedText,
                match.status,
                settings
            );
        }

        cursor = match.end;
    }

    if (cursor < text.length) {
        overlayEl.appendChild(document.createTextNode(text.slice(cursor)));
    }
}

const overlayDependencies = {
    getPrimarySubtitleIndex, selectPrimarySubtitle, getActiveSubtitles,
    getActiveSubtitleEntries, getSubtitleComprehensionLevel, shouldShowSubtitleForComprehensionLevel
};

export function renderSubtitleOverlay(options: SubtitleOverlayOptions, dependencies = overlayDependencies) {
    const entries = options.cues?.length
        ? options.cues.map((cue, i) => ({cue, index: options.cueIndices?.[i] ?? -1, text: cue.text}))
        : (options.texts ?? [options.text ?? ""]).filter(Boolean).map(text => ({index: -1, text}));
    renderSubtitleFrame(options.overlay, entries, options.highlighter ?? null, dependencies);
}

export function renderSubtitleFrame(
    overlay: HTMLElement | null, entries: SubtitleFrameEntry[],
    highlighter: SubtitleOverlayHighlighter | null, dependencies = overlayDependencies
) {
    const { getPrimarySubtitleIndex, selectPrimarySubtitle, getActiveSubtitles,
        getActiveSubtitleEntries, getSubtitleComprehensionLevel, shouldShowSubtitleForComprehensionLevel } = dependencies;
    if (!overlay) return;
    clearSubtitleOverlay(overlay);
    if (!entries.length) {
        updateSubtitleComprehensionBadge(null);
        return;
    }
    let badgeUpdated = false;
    const regions = new Map<string, HTMLElement>();
    const primaryIndex = getPrimarySubtitleIndex();

    for (const [position, entry] of entries.entries()) {
        const {display: text, level, visible} = resolveSubtitleEntry(
            entry, highlighter, getSubtitleComprehensionLevel, shouldShowSubtitleForComprehensionLevel
        );
        const { cue, index: cueIndex } = entry;
        if (cueIndex === primaryIndex || (primaryIndex < 0 && position === 0)) {
            updateSubtitleComprehensionBadge(level, level ? highlighter?.diagnoseVocabulary?.(text) : undefined, highlighter);
            badgeUpdated = true;
        }
        if (!visible) continue;
        const alignment = Number(cue?.alignment || 2);
        const line = document.createElement("div");
        line.className = "subtitle-overlay-line";
        line.classList.add(`subtitle-alignment-${alignment}`);
        if (cueIndex >= 0) line.dataset.subtitleIndex = String(cueIndex);
        if (cueIndex === primaryIndex) line.classList.add("primary");
        if (cue?.writingMode) line.style.writingMode = cue.writingMode;
        renderSubtitleOverlayLine(line, text, highlighter);
        if (cue) attachReadings(line, cue, text);

        if (cueIndex >= 0) {
            line.addEventListener("click", (event) => {
                event.stopPropagation();

                const selection = window.getSelection();
                if (selection && !selection.isCollapsed && selection.containsNode(line, true)) return;

                selectPrimarySubtitle(cueIndex);
                renderSubtitleOverlay({
                    overlay,
                    cues: getActiveSubtitles(),
                    cueIndices: getActiveSubtitleEntries().map(({ index }) => index),
                    highlighter
                }, dependencies);
            });
        }

        const layer = Number(cue?.layer || 0);
        const regionKey = getSubtitleRegionKey(cue);
        const positioned = cue?.positionX !== undefined && cue.positionY !== undefined;
        const key = positioned ? "positioned-" + position : regionKey;
        let region = regions.get(key);
        if (!region) {
            region = document.createElement("div");
            region.className = `subtitle-overlay-region subtitle-overlay-region-${regionKey}`;
            applyPositionedSubtitleRegion(region, cue);
            regions.set(key, region);
            overlay.appendChild(region);
        }
        if (positioned) region.style.zIndex = String(layer);
        else {
            line.style.position = "relative";
            line.style.zIndex = String(layer);
        }
        region.appendChild(line);
    }
    if (!badgeUpdated) updateSubtitleComprehensionBadge(null);
}

export function getSubtitleRegionKey(cue?: RuntimeSubtitleCue) {
    if (cue?.positionX !== undefined && cue?.positionY !== undefined) return `positioned-${cue.positionX}-${cue.positionY}`;
    const alignment = Number(cue?.alignment || 2);
    if (alignment >= 7) return "top";
    if (alignment >= 4) return "middle";
    return "bottom";
}

export function applyPositionedSubtitleRegion(region: HTMLElement, cue?: RuntimeSubtitleCue) {
    if (cue?.positionX === undefined || cue?.positionY === undefined) return;
    const x = Math.max(0, Math.min(100, cue.positionX / Number(cue.playResX || 384) * 100));
    const y = Math.max(0, Math.min(100, cue.positionY / Number(cue.playResY || 288) * 100));
    region.classList.add("subtitle-overlay-region-positioned");
    region.style.left = `${x}%`;
    region.style.top = `${y}%`;
    const alignment = Number(cue.alignment || 2);
    const translateX = alignment % 3 === 1 ? "0%" : (alignment % 3 === 0 ? "-100%" : "-50%");
    const translateY = alignment >= 7 ? "0%" : (alignment >= 4 ? "-50%" : "-100%");
    region.style.setProperty("--x", x + "cqw");
    region.style.setProperty("--y", y + "cqh");
    region.style.setProperty("--anchor-x", translateX);
    region.style.setProperty("--anchor-y", translateY);
}

export function renderSubtitleOverlayLine(overlayEl: HTMLElement, text: string, highlighter: SubtitleOverlayHighlighter | null) {
    if (!highlighter || highlighter.enabled !== true) {
        appendPlainSubtitleText(overlayEl, text);
        return;
    }

    renderHighlightedSubtitleOverlay(overlayEl, text, highlighter);
}
