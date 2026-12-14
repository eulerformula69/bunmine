import { RuntimeSubtitleCue } from "./model.js";
import { SubtitleComprehensionLevel } from "./comprehension-level.js";
import { AnkiWordStatus } from "../highlighter/word-status-store.js";
import { SubtitleHighlightStatusSetting } from "../highlighter/subtitles-highlighter.js";
import { SubtitleOverlayHighlighter, SubtitleOverlayOptions } from "./overlay-types.js";
import { getActiveSubtitleEntries,getActiveSubtitles,getPrimarySubtitleIndex,selectPrimarySubtitle } from "./timing.js";

import { getSubtitleComprehensionLevel,shouldShowSubtitleForComprehensionLevel } from "./comprehension-level.js";
import { resolveSubtitleEntry, subtitlePresentation, type SubtitleFrameEntry } from "./render-model.js";

// overlay rendering

let refreshBitmap: (() => void) | undefined;

export function setBitmapRenderer(refresh?: () => void) {
    refreshBitmap = refresh;
}

export function isBitmapRendererActive() {
    return Boolean(refreshBitmap);
}

export function clearSubtitleOverlay(overlayEl: HTMLElement | null) {
    if (!overlayEl) return;
    overlayEl.textContent = "";
}

export function updateSubtitleComprehensionBadge(level: SubtitleComprehensionLevel | null) {
    const badge = document.getElementById("comprehensionLevelBadge");

    if (!badge) return;

    if (!level) {
        badge.textContent = "";
        badge.classList.add("hidden");
        return;
    }

    badge.textContent = level;
    badge.classList.remove("hidden");
}

export function getSubtitleStatusSettings(highlighter: SubtitleOverlayHighlighter | null, status: AnkiWordStatus) {
    if (!highlighter || !highlighter.statusSettings) return null;
    return highlighter.statusSettings[status] || null;
}

export function appendPlainSubtitleText(overlayEl: HTMLElement, text: string) {
    overlayEl.textContent = text || "";
}

export function appendHighlightedToken(overlayEl: HTMLElement, token: string, status: AnkiWordStatus, settings: SubtitleHighlightStatusSetting | null) {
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
    const matches = highlighter.findMatchesInText?.(text) || [];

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
    if (refreshBitmap) return refreshBitmap();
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
    updateSubtitleComprehensionBadge(null);
    if (!entries.length) return;
    const policy = subtitlePresentation();
    const regions = new Map<string, HTMLElement>();
    const primaryIndex = getPrimarySubtitleIndex();

    for (const [position, entry] of entries.entries()) {
        const {display: text, level, visible, paintBitmap, useSourceStyle} = resolveSubtitleEntry(
            entry, policy, highlighter, getSubtitleComprehensionLevel, shouldShowSubtitleForComprehensionLevel
        );
        const { cue, index: cueIndex } = entry;
        if (cueIndex === primaryIndex || (primaryIndex < 0 && position === 0)) {
            updateSubtitleComprehensionBadge(level);
        }
        if (!visible) continue;
        if (paintBitmap) {
            paintBitmap();
            continue;
        }
        const alignment = Number(cue?.alignment || 2);
        const line = document.createElement("div");
        line.className = "subtitle-overlay-line";
        line.classList.add(`subtitle-alignment-${alignment}`);
        if (cueIndex >= 0) line.dataset.subtitleIndex = String(cueIndex);
        if (cueIndex === primaryIndex) line.classList.add("primary");
        if (cue?.writingMode) line.style.writingMode = cue.writingMode;
        if (useSourceStyle) applySubtitleCueStyle(line, cue);
        renderSubtitleOverlayLine(line, text, highlighter);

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
}

export function applySubtitleCueStyle(line: HTMLElement, cue?: RuntimeSubtitleCue) {
    if (!cue) return;
    if (cue.fontName) line.style.fontFamily = `"${cue.fontName}", "NotoSansJP", sans-serif`;
    if (cue.fontSize) line.style.fontSize = `${Math.max(0.6, Math.min(2.5, cue.fontSize / 40))}em`;
    if (cue.primaryColor) line.style.color = cue.primaryColor;
    if (cue.bold) line.style.fontWeight = "700";
    if (cue.italic) line.style.fontStyle = "italic";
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
