import { decodeVobSub, type parseVobSub } from "./vobsub.js";
import type { SubtitleReading } from "./model.js";

type Picture = ReturnType<typeof parseVobSub>["cues"][number];

// Logical x advances through characters, logical y advances to the next line.
// Vertical Japanese starts at the top right and moves down, then left.
function textGrid(width: number, height: number, vertical: boolean) {
    return {
        vertical,
        width: vertical ? height : width,
        height: vertical ? width : height,
        offset: vertical
            ? (x: number, y: number) => (x * width + width - 1 - y) * 4
            : (x: number, y: number) => (y * width + x) * 4
    };
}

type TextGrid = ReturnType<typeof textGrid>;

// Outlines can join the reading above a word to the main text. Measure the bright ink separately.
function inkBands(grid: TextGrid, pixels: Uint8ClampedArray, minimum: number) {
    const {width, height} = grid;
    const bands: {top: number; bottom: number; left: number; right: number}[] = [];
    for (let y = 0; y < height; y++) {
        let left = width, right = 0;
        for (let x = 0; x < width; x++) {
            const offset = grid.offset(x, y);
            if (!pixels[offset + 3] || pixels[offset] + pixels[offset + 1] + pixels[offset + 2] < minimum) continue;
            left = Math.min(left, x);
            right = x + 1;
        }
        if (!right) continue;
        const last = bands[bands.length - 1];
        if (!last || last.bottom !== y) {
            bands.push({top: y, bottom: y + 1, left, right});
        } else {
            last.bottom++;
            last.left = Math.min(last.left, left);
            last.right = Math.max(last.right, right);
        }
    }
    return bands;
}

function inkThreshold(picture: Picture) {
    const brightest = Math.max(...picture.rgba.map(([r, g, b, a]) => a ? r + g + b : 0));
    return Math.max(1, brightest * 0.6);
}

type Band = ReturnType<typeof inkBands>[number];

// Split separated readings, keeping the small spaces between kana.
function readingGroups(band: Band, grid: TextGrid, pixels: Uint8ClampedArray, threshold: number) {
    const groups: Band[] = [];
    for (let x = band.left; x < band.right; x++) {
        for (let y = band.top; y < band.bottom; y++) {
            const i = grid.offset(x, y);
            if (!pixels[i + 3] || pixels[i] + pixels[i + 1] + pixels[i + 2] < threshold) continue;
            const last = groups[groups.length - 1];
            if (!last || x - last.right > band.bottom - band.top) {
                groups.push({...band, left: x, right: x + 1});
            } else last.right = x + 1;
            break;
        }
    }
    return groups;
}

function crop(picture: Picture, pixels: Uint8ClampedArray, band: Band, vertical: boolean) {
    const left = Math.max(0, band.left - 3);
    const right = Math.min(vertical ? picture.height : picture.width, band.right + 3);
    const top = Math.max(0, band.top - 3);
    const bottom = Math.min(vertical ? picture.width : picture.height, band.bottom + 2);
    const width = vertical ? bottom - top : right - left;
    const height = vertical ? right - left : bottom - top;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let row = 0; row < height; row++) {
        const y = (vertical ? left : top) + row;
        const x = vertical ? picture.width - bottom : left;
        const start = (y * picture.width + x) * 4;
        data.set(pixels.subarray(start, start + width * 4), row * width * 4);
    }
    // Keep the source glyphs, but match the player's white text and black outline.
    const threshold = inkThreshold(picture);
    for (let i = 0; i < data.length; i += 4) {
        const color = data[i] + data[i + 1] + data[i + 2] >= threshold ? 255 : 0;
        data[i] = data[i + 1] = data[i + 2] = color;
    }
    return {width, height, data};
}

export function extractReadings(picture: Picture, text: string, vertical: boolean): SubtitleReading[] {
    if (!/\p{Script=Han}/u.test(text)) return [];
    const lines = [...text.matchAll(/[^\n]+/g)].filter(m => m[0].trim());
    let pixels: ReturnType<typeof decodeVobSub>;
    try {
        pixels = decodeVobSub(picture);
    } catch {
        // A corrupt picture must not prevent playback of the transcription.
        return [];
    }
    const grid = textGrid(picture.width, picture.height, vertical);
    const threshold = inkThreshold(picture);
    const bands = inkBands(grid, pixels, threshold);
    const size = (band: Band) => band.bottom - band.top;
    const tallest = Math.max(...bands.map(size));
    const main = bands.filter(b => size(b) >= tallest * 0.65);
    if (main.length !== lines.length) return [];

    const readings: SubtitleReading[] = [];
    main.forEach((base, i) => {
        const small = bands[bands.indexOf(base) - 1];
        if (!small || size(small) < size(base) * 0.28 || size(small) > size(base) * 0.62 ||
            base.top - small.bottom > size(base) * 0.35) return;
        const line = lines[i][0];
        const advances = [0];
        for (const char of line) {
            const width = /[（）]/u.test(char) ? 0.35 : /[ -~]/.test(char) ? 0.5 : 1;
            advances.push(advances[advances.length - 1] + width);
        }
        const cell = (base.right - base.left) / advances[advances.length - 1];
        for (const group of readingGroups(small, grid, pixels, threshold)) {
            const start = (group.left - base.left) / cell;
            const end = (group.right - base.left) / cell;
            const chars = Array.from(line);
            const covered = chars.map((char, j) => {
                const mid = advances[j] + 0.5;
                return /[\p{Script=Han}々]/u.test(char) && mid >= start - 0.15 && mid <= end + 0.15;
            });
            const first = covered.indexOf(true);
            const last = covered.lastIndexOf(true);
            if (first < 0 || !covered.slice(first, last + 1).every(Boolean)) continue;
            const offset = lines[i].index! + chars.slice(0, first).join("").length;
            const word = chars.slice(first, last + 1).join("");
            readings.push({offset, word, ...crop(picture, pixels, group, vertical)});
        }
    });
    return readings;
}
