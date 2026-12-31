import assert from "node:assert/strict";
import {installDom} from "./dom-environment.mjs";

const dom = installDom();
const el = id => document.getElementById(id);
const draft = el("draft");
const {renderMachineDraft} = await import("../dist/esm/player/fragment-draft.js");
const first = "𠮷田さんが来た", second = "駅で待っている", raw = first + second;
const gap = Array.from(first).length;
function assertPlain(text) {
    assert.equal(draft.textContent, text);
    assert.ok(!draft.classList.contains("asr-paused"));
    assert.equal(draft.querySelectorAll(".asr-pause").length, 0);
}
function assertDecorated() {
    assert.equal(draft.textContent, raw);
    assert.ok(draft.classList.contains("asr-paused"));
    assert.equal(draft.firstChild.textContent, first);
    assert.equal(draft.querySelector(".asr-pause").textContent, second);
}
for (const offsets of [undefined, [], [-1], [0], [1.5], [NaN], [gap, gap], [gap, 2], [gap, Array.from(raw).length], [String(gap)], {a: gap}]) {
    renderMachineDraft(draft, raw, offsets);
    assertPlain(raw);
}
for (const [text, offset] of [["か\u3099き",1], ["甲👨‍👩‍👧‍👦乙",3], ["明日 行く",2], ["「またね」",1], ["明日、行く",2]]) {
    renderMachineDraft(draft, text, [offset]);
    assertPlain(text);
}
renderMachineDraft(draft, "明日、行く", [3]);
assert.equal(draft.querySelector(".asr-pause").textContent, "行く");
renderMachineDraft(draft, raw, [2, gap]);
assert.equal(draft.querySelectorAll(".asr-pause").length, 2);
assert.equal(draft.textContent, raw);
const segmenter = Intl.Segmenter;
try {
    Intl.Segmenter = undefined;
    renderMachineDraft(draft, raw, [gap]);
    assertPlain(raw);
} finally { Intl.Segmenter = segmenter; }
renderMachineDraft(draft, raw, [gap]);
assertDecorated();

const video = document.querySelector("video");
Object.defineProperty(video, "duration", {value:100});
video.currentTime = 27;
const {state} = await import("../dist/esm/core/state.js");
state.currentVideoFile = "synthetic.mp4";
state.currentLang = "en";
const {getCurrentVideoPayload} = await import("../dist/esm/video/media-payload.js");
const {createAnkiMediaController} = await import("../dist/esm/player/anki-actions.js");
const {bindFragment} = await import("../dist/esm/player/fragment.js");
const {t} = await import("../dist/esm/core/translate.js");
const controller = createAnkiMediaController({
    translate:t, getVideoPayload:getCurrentVideoPayload, getValidatedVolume:()=>0.8,
    resetRuntimeHighlightPrefetch(){}, refreshKnownWord:async()=>{}, getHighlightWordFields:()=>["Word"],
    ensureSubtitleStatuses:async()=>{}, prefetchSubtitleStatuses(){}
});
el("ankiUrl").value = "http://anki.invalid";
el("deckName").value = "Fixture";
el("sentenceFuriganaField").value = "";
el("wordAudioField").value = "";
const editor = bindFragment(video, {getRange:()=>null,set(){}}, {controller,leaveReview(){},refresh:async()=>{}});
let notes=[1], withPauses=true, writes=[], captures=[], media=[];
const word=first.slice(-2)+second.slice(0,1);
globalThis.fetch = async (url, init={}) => {
    const b = JSON.parse(init.body || "{}");
    if (url === "http://anki.invalid") {
        assert.equal(b.version,6);
        if(b.action==="findNotes"){
            if(b.params.query===""||b.params.query==="added:1")return Response.json({result:[...notes]});
            assert.match(b.params.query,/^deck:"Fixture" nid:\d+$/);
            return Response.json({result:[Number(b.params.query.split("nid:")[1])]});
        }
        if(b.action==="notesInfo")return Response.json({result:[{noteId:b.params.notes[0],fields:{Word:{value:word},Sentence:{value:""},Picture:{value:""},SentenceAudio:{value:""}}}]});
        if(b.action==="updateNoteFields"){writes.push(b.params.note);return Response.json({result:null});}
    }
    if(url.endsWith("/asr-fragment"))return Response.json({...b,sourceVersion:"test-v1",modelVersion:"fixture",trackIndex:"2",language:"ja",model:"Fixture",
        text:b.recognize?raw:"",...(withPauses?{breakOffsets:[gap]}:{})});
    if(url.endsWith("/mining-candidates")) {captures.push(b.snapshot);return Response.json({candidate:{id:99}});}
    if(url.endsWith("/screenshot") || url.endsWith("/audio-to-anki")) {media.push({url,b});return Response.json({filename:url.endsWith("/screenshot")?"clip.jpg":"clip.mp3"});}
    throw Error("Unexpected request: "+url);
};
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(test){
    for(let i=0;i<200;i++){if(test())return;await wait(15);}
    assert.fail("Timed out: "+el("fragment").querySelector("small").textContent);
}
async function recognize() {
    if(!editor.active()) el("ask").click();
    else el("recognize").click();
    await until(()=>draft.textContent===raw || !el("useRecognition").hidden);
}
function selectCross() {
    const range=document.createRange(), a=draft.firstChild,b=draft.querySelector(".asr-pause").firstChild;
    range.setStart(a,a.length-2);range.setEnd(b,1);
    const selection=window.getSelection();
    selection.removeAllRanges();selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    assert.equal(selection.toString(),word);
    assert.equal(el("saveFragment").disabled,false);
}
await recognize();
assertDecorated();
selectCross();
el("saveFragment").click();
await until(()=>captures.length===1 && el("fragment").dataset.state==="saved");
const snap=captures[0];
assert.deepEqual([snap.combinedText,snap.selectedWord,snap.trackIndex,snap.audioStart,snap.audioEnd,snap.targetTime,snap.transcriptOrigin],
    [raw,word,"2",19,27,23,"asr"]);
assert.ok(!("breakOffsets" in snap));
selectCross();
el("mineFragment").click();
await until(()=>el("fragment").querySelector("small").textContent.includes("Yomitan"));
notes.push(2);
await until(()=>writes.length===1 && el("fragment").dataset.state==="saved");
assert.deepEqual(writes[0].fields,{Picture:'<img src="clip.jpg">',SentenceAudio:'[sound:clip.mp3]',
    Sentence:first.slice(0,-2)+"<b>"+word+"</b>"+second.slice(1)});
assert.equal(media.find(x=>x.url.endsWith("/screenshot")).b.text,raw);
const audio=media.find(x=>x.url.endsWith("/audio-to-anki")).b;
assert.deepEqual([audio.start,audio.end,audio.trackIndex],[19,27,"2"]);
selectCross();
const a=draft.firstChild,b=draft.querySelector(".asr-pause").firstChild;
draft.dispatchEvent(new window.InputEvent("beforeinput",{inputType:"insertText",cancelable:true,bubbles:true,data:" "}));
assert.ok(!draft.classList.contains("asr-paused"));
assert.equal(draft.firstChild,a);
assert.equal(draft.querySelector(".asr-pause").firstChild,b);
assert.equal(window.getSelection().toString(),word);
b.textContent=" "+second;
draft.dispatchEvent(new Event("input"));
assert.equal(draft.textContent,first+" "+second);
assert.equal(JSON.parse(window.sessionStorage.getItem("bunmine.fragment.draft.v1")).text,first+" "+second);
await recognize();
assert.equal(draft.textContent,first+" "+second);
assert.equal(el("useRecognition").hidden,false);
assert.ok(!draft.classList.contains("asr-paused"));
el("useRecognition").click();
assertDecorated();
const node=draft.firstChild;
draft.dispatchEvent(new window.CompositionEvent("compositionstart"));
assert.ok(!draft.classList.contains("asr-paused"));
assert.equal(draft.firstChild,node);
assert.equal(draft.textContent,raw);
el("deleteDraft").click();
el("resume").click();
el("restoreFragment").click();
await until(()=>draft.textContent===raw);
assertPlain(raw); // A verified old restored text has no fresh timing hints, even if metadata response supplied some.
withPauses=false;
el("resume").click();
await recognize();
assertPlain(raw);
withPauses=true;
el("resume").click();
await recognize();
assertDecorated();
const left=document.querySelector("#clipRange [role=slider]");
left.dispatchEvent(new window.KeyboardEvent("keydown",{key:"ArrowRight"}));
assertPlain("");
dom.window.close();
console.log("ASR phrase gaps: Unicode boundaries, exact candidate/Anki snapshots, edits, restore, and stale range");
