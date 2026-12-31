import assert from "node:assert/strict";
import { installDom } from "./dom-environment.mjs";
const dom = installDom();
const overlay = document.getElementById("subtitleOverlay");
const badge = document.getElementById("comprehensionLevelBadge");
// The control dock must not share the video surface with any subtitle renderer.
const stage = overlay.closest(".player-stage");
assert.ok(stage);
assert.equal(stage.querySelector("video")?.id, "video");
assert.equal(stage.querySelector("canvas")?.id, "vobSub");
assert.equal(stage.nextElementSibling?.id, "controls");
const {renderSubtitleOverlay} = await import("../dist/esm/subtitles/subtitles.js");
const {removeSubtitleAnnotations} = await import("../dist/esm/subtitles/display-text.js");
const cues = [
    { start: 414.28, end: 416.25, text: "ちょっと被服室にもってくる！" },
    { start: 415.16, end: 416.23, text: "えッ ちょ まッ…" }
];
let primary = 0;
let hiddenLevel = null;
const highlighter = {
    enabled: true,
    statusSettings: { mature: { enabled: true, color: "#2f9d4f" } },
    findMatchesInText: () => [{ start: 0, end: 2, status: "mature" }]
};
const context = {
    getPrimarySubtitleIndex: () => primary,
    selectPrimarySubtitle: (index) => { primary = index; },
    getActiveSubtitles: () => cues,
    getActiveSubtitleEntries: () => cues.map((cue, index) => ({ cue, index })),
    getSubtitleComprehensionLevel: (text) => text === cues[0].text ? "i+0" : "i+1",
    shouldShowSubtitleForComprehensionLevel: (level) => level !== hiddenLevel
};
const render = (options = {}) => renderSubtitleOverlay({
    overlay, cues, cueIndices: [0, 1], highlighter, ...options
}, context);
const lines = () => Array.from(overlay.children).flatMap(region => Array.from(region.children));
const checkHighlights = () => {
    assert.equal(lines().length, 2);
    for (const line of lines()) {
        assert.equal(line.children[0].style.color, "rgb(47, 157, 79)");
    }
};

render();
checkHighlights();
assert.equal(badge.textContent, "i+0");
assert.equal(overlay.children.length, 1);
assert.deepEqual(lines().map((line) => line.textContent), cues.map((cue) => cue.text));
lines()[1].click();
assert.equal(primary, 1);
checkHighlights();
assert.equal(badge.textContent, "i+1");

hiddenLevel = "i+1";
render();
assert.equal(lines().length, 1);
assert.equal(lines()[0].textContent, cues[0].text);
hiddenLevel = null;
render({ highlighter: { ...highlighter, enabled: false } });
assert.ok(lines().every((line) => line.children.length === 0));


render({ cues: [cues[0], { ...cues[1], alignment: 8 }] });
assert.equal(overlay.children.length, 2);
assert.match(overlay.children[1].className, /region-top/);
render({ cues: [{ ...cues[0], positionX: 192, positionY: 144 }] });
assert.equal(overlay.children[0].style.left, "50%");
assert.equal(overlay.children[0].style.getPropertyValue("--anchor-x"), "-50%");
assert.equal(overlay.children[0].style.getPropertyValue("--anchor-y"), "-100%");
const styled = {...cues[0], positionX: 192, positionY: 144, alignment: 8, fontName: "Example", bold: true};
render({cues: [styled]});
assert.equal(lines()[0].style.fontFamily, "");
assert.equal(lines()[0].style.fontWeight, "");
assert.equal(overlay.firstChild.style.left, "50%");
assert.equal(overlay.firstChild.style.getPropertyValue("--anchor-x"), "-50%");
assert.equal(overlay.firstChild.style.getPropertyValue("--anchor-y"), "0%");
render({cues: [{...styled, layer: 3, writingMode: "vertical-rl"}, {...styled, layer: 1}]});
assert.equal(lines()[0].style.writingMode, "vertical-rl");
assert.deepEqual([...overlay.children].map(region => region.style.zIndex), ["3", "1"]);
render({ cues: [] });
assert.equal(overlay.children.length, 0);
assert.equal(badge.textContent, "");

// Unknown comprehension must not flash on screen before Sudachi finishes.
const unresolved = { ...highlighter, canAnalyze: () => false,
    getUnknownKanjiTokenCount: () => null };
hiddenLevel = "i+0";
render({ cues: [cues[0]], highlighter: unresolved });
assert.equal(lines().length, 0, "Pending analysis must not bypass i+N threshold");
hiddenLevel = null;
render({ cues: [cues[0]], highlighter: unresolved });
assert.equal(lines().length, 1, "With i+0 minimum, pending subtitles remain visible");
const resolvedZero = { ...highlighter, canAnalyze: () => true,
    getUnknownKanjiTokenCount: () => 0 };
// The injected comprehension level returns i+0 for this cue; hide it at i+1.
hiddenLevel = "i+0";
render({ cues: [cues[0]], highlighter: resolvedZero });
assert.equal(lines().length, 0);
hiddenLevel = null;
render({ cues: [cues[1]], highlighter: resolvedZero });
assert.equal(lines().length, 1, "Known allowed i+1 must show");

assert.equal(removeSubtitleAnnotations("（太郎） 行くぞ【ドアが閉まる】"), "行くぞ");
assert.equal(removeSubtitleAnnotations("[whispers]\nHello (quietly)"), "Hello");
assert.equal(removeSubtitleAnnotations("（（小声）太郎）話す"), "話す");
assert.equal(removeSubtitleAnnotations("「（本当だよ）」"), "「」");

document.getElementById("subtitleAnnotationsVisible").checked = false;
render({ cues: [{ ...cues[0], text: "（太郎） 行くぞ" }, { ...cues[1], text: "【物音】" }] });
assert.deepEqual(lines().map((line) => line.textContent), ["行くぞ"]);

// LAN clients cannot query the private Anki index. Keep ordinary captions visible.
document.documentElement.setAttribute("data-lan", "");
globalThis.fetch = async () => Response.json({ settings: { language: "en" } });
const { initializeMachineSettings } = await import("../dist/esm/core/machine-settings.js");
const { loadSettings } = await import("../dist/esm/core/settings.js");
await initializeMachineSettings();
loadSettings();
renderSubtitleOverlay({
    overlay, cues: [cues[0]],
    highlighter: { canAnalyze: () => false, getUnknownKanjiTokenCount: () => null }
});
assert.equal(overlay.textContent, cues[0].text);
console.log("Subtitle overlay tests passed");

dom.window.close();
