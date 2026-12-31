/// <reference lib="es2022.intl" />

// These gaps are visual only. Keep the text (and native selection) identical to the ASR result.
function partsAtPauses(text: string, offsets: unknown): string[] {
    if (!Array.isArray(offsets) || !offsets.length || typeof Intl.Segmenter !== "function") return [text];
    const chars = Array.from(text);
    if (offsets.length >= chars.length) return [text];
    const graphemes = new Set(Array.from(new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(text), part => part.index));
    const parts: string[] = [];
    let previous = 0, index = 0, lastGap = 0;
    for (const offset of offsets) {
        if (!Number.isSafeInteger(offset) || offset <= previous || offset >= chars.length) return [text];
        index += chars.slice(previous, offset).join("").length;
        previous = offset;
        if (!graphemes.has(index)) return [text];
        // Don't double existing spaces or put a visual gap on the wrong side of punctuation.
        if (!/[\p{L}\p{N}\p{Pe}\p{Pf}\p{Po}]/u.test(chars[offset - 1]) || !/[\p{L}\p{N}]/u.test(chars[offset])) continue;
        parts.push(chars.slice(lastGap, offset).join(""));
        lastGap = offset;
    }
    parts.push(chars.slice(lastGap).join(""));
    return parts;
}

export function renderMachineDraft(draft: HTMLElement, text: string, offsets?: number[]) {
    const [first, ...later] = partsAtPauses(text, offsets);
    draft.classList.toggle("asr-paused", later.length > 0);
    draft.replaceChildren(first, ...later.map(part => {
        const span = draft.ownerDocument.createElement("span");
        span.className = "asr-pause";
        span.textContent = part;
        return span;
    }));
}
