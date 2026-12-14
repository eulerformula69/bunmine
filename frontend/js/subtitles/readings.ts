import type { RuntimeSubtitleCue } from "./model.js";

// Keep the highlighted base text selectable. Ruby contains no extra text nodes.
export function attachReadings(line: HTMLElement, cue: RuntimeSubtitleCue, display: string) {
    if (!cue.readings) return;
    const vertical = cue.writingMode?.startsWith("vertical");
    for (const reading of cue.readings()) {
        const {word, offset, width, height, data} = reading;
        let start = offset;
        if (display !== cue.text) {
            start = display.indexOf(word);
            if (start < 0 || cue.text.indexOf(word) !== cue.text.lastIndexOf(word)) continue;
        }
        if (display.slice(start, start + word.length) !== word) continue;
        const nodes = document.createTreeWalker(line, window.NodeFilter.SHOW_TEXT);
        let cursor = 0;
        const range = document.createRange();
        for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
            const next = cursor + (node.textContent?.length ?? 0);
            if (start >= cursor && start < next) range.setStart(node, start - cursor);
            const end = start + word.length;
            if (end <= next) {
                range.setEnd(node, end - cursor);
                break;
            }
            cursor = next;
        }
        const image = document.createElement("canvas");
        image.width = width;
        image.height = height;
        const context = image.getContext("2d");
        if (!context) continue;
        context.putImageData(new ImageData(data, width, height), 0, 0);
        const length = vertical ? height / width : width / height;
        image.style.inlineSize = Math.min(Array.from(word).length * 1.15, length * 0.52) + "em";
        const rt = document.createElement("rt");
        rt.setAttribute("aria-hidden", "true");
        rt.append(image);
        const ruby = document.createElement("ruby");
        ruby.append(range.extractContents(), rt);
        range.insertNode(ruby);
    }
}
