// Logical x advances through characters, logical y advances to the next line.
// Vertical Japanese starts at the top right and moves down, then left.
export function textGrid(width: number, height: number, vertical: boolean) {
    return {
        vertical,
        width: vertical ? height : width,
        height: vertical ? width : height,
        offset: vertical
            ? (x: number, y: number) => (x * width + width - 1 - y) * 4
            : (x: number, y: number) => (y * width + x) * 4
    };
}

export type TextGrid = ReturnType<typeof textGrid>;

interface Bounds {
    left: number;
    right: number;
    top: number;
    bottom: number;
}

// The bitmap is cropped to visible ink. In particular, a final punctuation
// mark can lose most of its right bearing while retaining a full cell in HTML.
function findGaps(box: Bounds, grid: TextGrid, pixels: Uint8ClampedArray, threshold: number) {
    const gaps = [];
    let start = box.left;
    for (let x = box.left; x < box.right; x++) {
        for (let y = Math.round(box.top); y < Math.round(box.bottom); y++) {
            const i = grid.offset(x, y);
            if (!pixels[i + 3] || pixels[i] + pixels[i + 1] + pixels[i + 2] < threshold) continue;
            if (x > start) gaps.push({center: (start + x) / 2, width: x - start});
            start = x + 1;
            break;
        }
    }
    return gaps;
}

function cellWidths(text: string, box: Bounds, gaps: ReturnType<typeof findGaps>) {
    const widths = new Array<number>(text.length).fill(1);
    for (let i = 0; i < text.length; i++) {
        if (/[（）]/u.test(text[i])) widths[i] = 0.35;
        else if (text.charCodeAt(i) >= 0x3000 && /[\p{Ps}\p{Pe}]/u.test(text[i])) widths[i] = 0.45;
        else if (/[ 0-9]/u.test(text[i])) widths[i] = 0.5;
    }
    // A standalone digit fills a cell. In groups the same characters use half cells.
    for (const match of text.matchAll(/[０-９]{2,}/gu)) {
        widths.fill(0.5, match.index!, match.index! + match[0].length);
    }

    const height = box.bottom - box.top;
    for (const i of [0, text.length - 1]) {
        if (widths[i] !== 1 || text.charCodeAt(i) < 0x3000 || !/\p{P}/u.test(text[i])) continue;
        const edge = i === 0 ? box.left : box.right;
        const gap = gaps.find(g => g.width > height * 0.2 && Math.abs(g.center - edge) < height);
        if (gap) widths[i] = Math.max(0.35, Math.abs(gap.center - edge) / height);
    }

    let total = widths.reduce((a, b) => a + b, 0);
    let offset = 0;
    for (let i = 0; i < text.length; i++) {
        if (text[i] === " ") {
            const center = box.left + (box.right - box.left) * (offset + widths[i] / 2) / total;
            const gap = gaps.find(g => Math.abs(g.center - center) <= g.width / 2);
            if (gap) {
                // Leave room for the side bearings of the two neighboring glyphs.
                const space = Math.min(1, Math.max(0.5, gap.width / height - 0.15));
                total += space - widths[i];
                widths[i] = space;
            }
        }
        offset += widths[i];
    }
    return widths;
}

export function appendLineText(line: HTMLElement, text: string, box: Bounds,
    grid: TextGrid, pixels: Uint8ClampedArray, threshold: number) {
    const gaps = /[ \p{P}]/u.test(text) ? findGaps(box, grid, pixels, threshold) : [];
    const widths = cellWidths(text, box, gaps);
    // Keep original UTF-16 offsets and contiguous text runs for native selection.
    const advances = [0];
    for (const width of widths) advances.push(advances[advances.length - 1] + width);

    let start = 0;
    for (let i = 0; i < text.length; i++) {
        if ((widths[i] === 1 && text[i] !== " ") || /[0-9]/u.test(text[i])) continue;
        if (i > start) line.append(text.slice(start, i));
        const span = document.createElement("span");
        const from = i;
        if (text[i] === " ") {
            span.style.wordSpacing = (widths[i] - 0.28) + "em";
        } else {
            span.style.letterSpacing = (widths[i] - 1) + "em";
            while (i + 1 < text.length && /[０-９]/u.test(text[i + 1]) && widths[i + 1] === widths[from]) i++;
        }
        span.textContent = text.slice(from, i + 1);
        line.append(span);
        start = i + 1;
    }
    if (start < text.length) line.append(text.slice(start));
    return advances;
}
