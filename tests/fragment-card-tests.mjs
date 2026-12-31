import assert from "node:assert/strict";
import {installDom} from "./dom-environment.mjs";

const dom = installDom();
const el = id => document.getElementById(id);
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
const {buildSentenceFurigana} = await import("../dist/esm/anki/furigana.js");
assert.equal(await buildSentenceFurigana("A < B & C",async()=>[],true),"A&nbsp;&lt;&nbsp;B&nbsp;&amp;&nbsp;C");
el("subtitleAnnotationsVisible").checked=false;
const edited="猫だね（小声） <3 & 4";
const controller = createAnkiMediaController({
    translate:t, getVideoPayload:getCurrentVideoPayload, getValidatedVolume:()=>0.8,
    resetRuntimeHighlightPrefetch(){}, refreshKnownWord:async()=>{}, getHighlightWordFields:()=>["Word"],
    ensureSubtitleStatuses:async()=>{}, prefetchSubtitleStatuses(){}
});
el("ankiUrl").value = "http://anki.invalid";
el("deckName").value = "Fixture";
el("sentenceFuriganaField").value = "";
const editor = bindFragment(video, {getRange:()=>null,set(){}}, {controller,leaveReview(){},refresh:async()=>{}});
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function until(test) {
    for(let i=0;i<200;i++){ if(test()) return; await pause(10); }
    assert.fail("Timed out: " + el("fragment").querySelector("small").textContent);
}
const json = (body,status=200)=>new Response(JSON.stringify(body),{status});
let notes = [30], inDeck = true, word = "猫", version = "V1", failAudio = false, lookupFails = false;
let writes = [], media = [], requests = [], rejectedUrls = [];
globalThis.fetch = async (url, init={}) => {
    const b = JSON.parse(init.body || "{}");
    requests.push({url, b});
    if (url === "http://anki.invalid") {
        assert.equal(b.version,6);
        if (b.action === "findNotes") {
            if (lookupFails) return json({error:"Anki offline"});
            if (b.params.query === "") return json({result:[29,...notes]}); // 29 is an old note without a recent card.
            if (b.params.query === "added:1") return json({result:[...notes]});
            assert.match(b.params.query,/^deck:"Fixture" nid:\d+$/);
            return json({result:inDeck ? [Number(b.params.query.split("nid:")[1])] : []});
        }
        if (b.action === "notesInfo") return json({result:[{noteId:b.params.notes[0], fields:{
            Word:{value:word}, Sentence:{value:""}, Picture:{value:""}, SentenceAudio:{value:""}
        }}]});
        if (b.action === "updateNoteFields") {
            writes.push(b.params.note); return json({result:null});
        }
    }
    if (url.endsWith("/asr-fragment")) return json({...b,sourceVersion:version,trackIndex:"2",model:"Fixture",
        language:"ja",modelVersion:"fixture",text:b.recognize ? "猫かな" : ""});
    if (url.endsWith("/screenshot") || url.endsWith("/audio-to-anki")) {
        media.push({url,b});
        if (failAudio && url.endsWith("/audio-to-anki")) return json({error:"Offline fixture audio"},503);
        return json({filename:url.endsWith("screenshot")?"clip.jpg":"clip.mp3"});
    }
    if (url.endsWith("/japanese/analyze")) {
        return json({items:b.texts.map(text=>({text,tokens:[{start:0,end:text.length,surface:text,lemma:text,role:"lexical"}]}))});
    }
    // No outgoing requests, candidate storage, real collection or Yomitan extension.
    rejectedUrls.push(url);
    throw new Error("Unmocked: " + url);
};
const status = () => el("fragment").querySelector("small").textContent;
const open = async () => {
    if(editor.active()) el("resume").click();
    el("ask").click();
    await until(()=>el("draft").textContent === "猫かな");
    el("draft").textContent = edited;
    el("draft").dispatchEvent(new Event("input"));
    const range = document.createRange();
    range.setStart(el("draft").firstChild,0); range.setEnd(el("draft").firstChild,1);
    const selection=window.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event("selectionchange"));
    assert.equal(el("mineFragment").hidden,false);
    assert.equal(el("saveFragment").hidden,false);
};
const arm = async () => {
    el("mineFragment").click();
    await until(()=>status().includes("Yomitan"));
    assert.equal(el("mineFragment").textContent,"Cancel");
};
await open();
await arm();
// Looking up a dictionary entry may collapse the selection. The armed scene must not change.
window.getSelection().removeAllRanges();
document.dispatchEvent(new Event("selectionchange"));
assert.equal(el("mineFragment").hidden,false);
assert.equal(el("mineFragment").textContent,"Cancel");
const selectAgain=()=>{const r=document.createRange(); r.setStart(el("draft").firstChild,0);r.setEnd(el("draft").firstChild,1);
    window.getSelection().removeAllRanges();window.getSelection().addRange(r);document.dispatchEvent(new Event("selectionchange"));};
notes.push(29,31); // An old note gets a new sibling card alongside the new Yomitan note.
await until(()=>el("fragment").dataset.state === "saved");
assert.deepEqual(writes, [{id:31, fields:{Picture:'<img src="clip.jpg">',SentenceAudio:'[sound:clip.mp3]',Sentence:'<b>猫</b>だね（小声） &lt;3 &amp; 4'}}]);
const picture=media.find(x=>x.url.endsWith("/screenshot")).b;
assert.equal(picture.time,23);
assert.equal(picture.text,edited);
const audio=media.find(x=>x.url.endsWith("/audio-to-anki")).b;
assert.deepEqual([audio.start,audio.end,audio.trackIndex,audio.filename],[19,27,"2","synthetic.mp4"]);
selectAgain();
// Same editor/word cannot export twice by double clicking.
el("mineFragment").click();
assert.equal(writes.length,1);
assert.ok(editor.active());

await open(); await arm(); notes.push(32,33);
await until(()=>el("fragment").dataset.state === "error");
assert.equal(status(),t("candidateMultiple"));
await arm(); inDeck=false; notes.push(34);
await until(()=>el("fragment").dataset.state === "error");
assert.match(status(),/Fixture/);
assert.equal(writes.length,1);
inDeck=true;
await arm(); el("resume").click(); notes.push(35);
await pause(780);
assert.equal(writes.length,1);
await open(); await arm(); notes.push(36); version="changed";
await until(()=>el("fragment").dataset.state === "error");
assert.equal(status(),t("fragStale"));
assert.equal(writes.length,1);

version="V1"; await open(); await arm(); failAudio=true; notes.push(37);
await until(()=>el("fragment").dataset.state === "error");
assert.equal(el("mineFragment").textContent,t("fragCardRetry"));
failAudio=false;
const queriesBefore=requests.filter(r=>r.b.params?.query==="added:1").length;
el("mineFragment").click(); // Retry the same note, not another dictionary card.
await until(()=>el("fragment").dataset.state === "saved");
assert.equal(writes.at(-1).id,37);
assert.equal(requests.filter(r=>r.b.params?.query==="added:1").length,queriesBefore);
await open(); lookupFails=true; el("mineFragment").click();
await until(()=>el("fragment").dataset.state === "error");
assert.equal(el("draft").textContent,edited);
assert.equal(el("saveFragment").disabled,false);
lookupFails=false;
await arm(); word="犬"; notes.push(38);
await until(()=>el("fragment").dataset.state === "error");
assert.equal(status(),t("candidateMismatch"));
assert.equal(writes.length,2);
word="猫";
await arm(); const now=Date.now;
try {
    Date.now=()=>now()+61_000;
    await until(()=>el("fragment").dataset.state === "error");
    assert.equal(status(),t("fragCardTimeout"));
    assert.equal(writes.length,2);
} finally { Date.now=now; }
await arm(); el("mineFragment").click();
assert.equal(el("fragment").dataset.state,"ready");
await pause(780);
assert.equal(writes.length,2);
assert.ok(requests.every(r=>!r.url.includes("/mining-candidates")));
assert.deepEqual(rejectedUrls,[]);
dom.window.close();
