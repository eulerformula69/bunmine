import type { SubtitleOverlayHighlighter } from "./overlay-types.js";
import { inkThreshold, type Picture, type VobSubLine } from "./vobsub-text.js";

// Use the selectable text's actual spacing, including narrow speaker brackets.
function characterBoundary(row: VobSubLine, offset: number) {
    const {line, left, right, start, end} = row;
    if (offset <= start) return Math.round(left);
    if (offset >= end) return Math.round(right);
    const rect = line.getBoundingClientRect();
    let remaining = offset - start;
    const vertical = row.grid.vertical;
    if (vertical ? rect.height : rect.width) {
        const nodes = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
            const length = node.textContent?.length ?? 0;
            if (remaining < length) {
                const range = document.createRange();
                range.setStart(node, remaining);
                range.collapse(true);
                const caret = range.getBoundingClientRect();
                const fraction = vertical
                    ? (caret.top - rect.top) / rect.height
                    : (caret.left - rect.left) / rect.width;
                return Math.round(left + (right - left) * Math.max(0, Math.min(1, fraction)));
            }
            remaining -= length;
        }
    }
    const fraction = row.advances[offset - start] / row.advances[end - start];
    return Math.round(left + (right - left) * fraction);
}

// A small font metric difference should not split the strokes of a character.
function nearestGap(row: VobSubLine, offset: number, isInk: (i: number) => boolean) {
    const center = characterBoundary(row, offset);
    if (offset <= row.start || offset >= row.end) return center;
    const radius = Math.round((row.bottom - row.top) * 0.16);
    for (let distance = 0; distance <= radius; distance++) {
        for (const x of [center - distance, center + distance]) {
            if (x <= row.left || x >= row.right) continue;
            let y = Math.round(row.top);
            while (y < Math.round(row.bottom) && !isInk(row.grid.offset(x, y))) y++;
            if (y === Math.round(row.bottom)) return x;
        }
    }
    return center;
}

export function colorVobSub(picture: Picture, pixels: Uint8ClampedArray, rows: VobSubLine[],
    text: string, highlighter: SubtitleOverlayHighlighter) {
    if (!highlighter.enabled) return;
    const matches = highlighter.findMatchesInText?.(text) ?? [];
    const settings = highlighter.statusSettings;
    const minimum = inkThreshold(picture);
    const isInk = (i: number) => pixels[i + 3] > 0 && pixels[i] + pixels[i + 1] + pixels[i + 2] >= minimum;
    const regions = [];
    for (const match of matches) {
        const style = settings?.[match.status];
        if (!style?.enabled || !/^#[\da-f]{6}$/i.test(style.color)) continue;
        const rgb = parseInt(style.color.slice(1), 16);
        for (const row of rows) {
            if (match.end <= row.start || match.start >= row.end) continue;
            const left = nearestGap(row, match.start, isInk);
            const right = nearestGap(row, match.end, isInk);
            regions.push({left, right, row, rgb});
        }
    }
    for (const {left, right, row, rgb} of regions) {
        for (let y = Math.round(row.top); y < Math.round(row.bottom); y++) {
            for (let x = left; x < right; x++) {
                const i = row.grid.offset(x, y);
                if (!isInk(i)) continue;
                pixels[i] = rgb >> 16;
                pixels[i + 1] = (rgb >> 8) & 255;
                pixels[i + 2] = rgb & 255;
            }
        }
    }
}
