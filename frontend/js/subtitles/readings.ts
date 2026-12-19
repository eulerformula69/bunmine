import { getJapaneseAnalysisSync } from "../japanese/backend-analysis.js";
import { katakanaToHiragana } from "../highlighter/word-status-store.js";
import { splitKanjiStemAndKanaTail } from "../anki/furigana.js";
import type { RuntimeSubtitleCue } from "./model.js";

// Keep the highlighted base text selectable. Ruby contains no extra text nodes.
export function attachReadings(line: HTMLElement, cue: RuntimeSubtitleCue, display: string) {
    if (!cue.readings) return;
    const analysis = getJapaneseAnalysisSync(cue.text);
    if (!analysis?.complete) return;
    for (const reading of cue.readings()) {
        const {word, offset} = reading;
        const tokens = analysis.tokens.filter(t => t.start >= offset && t.start < offset + word.length);
        const parts = tokens.map(t => splitKanjiStemAndKanaTail(t.surface, katakanaToHiragana(t.reading || "")));
        if (parts.map(p => p.stem).join("") !== word) continue;
        const kana = parts.map(p => p.stemReading).join("");
        if (!/^[ぁ-ゖー]+$/u.test(kana)) continue;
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
        const rt = document.createElement("rt");
        rt.setAttribute("aria-hidden", "true");
        rt.dataset.reading = kana;
        const ruby = document.createElement("ruby");
        const base = range.extractContents();
        const color = base.querySelector<HTMLElement>(".subtitle-word")?.style.color;
        if (color) rt.style.color = color;
        ruby.append(base, rt);
        range.insertNode(ruby);
    }
}
