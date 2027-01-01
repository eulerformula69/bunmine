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
            if (b.params.query === 'deck:"Fixture"') return json({result:[...notes]});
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
    if (url.endsWith("/animated-webp")) {
        media.push({url,b});
        return json({filename:"clip.webp"});
    }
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
const update = () => el("mineFragment").click();
const saved = () => until(()=>el("fragment").dataset.state === "saved");
const failed = () => until(()=>el("fragment").dataset.state === "error");
await open();
window.getSelection().removeAllRanges();
document.dispatchEvent(new Event("selectionchange"));
assert.equal(el("mineFragment").hidden,false);
assert.equal(el("saveFragment").hidden,true);
assert.equal(el("mineFragment").textContent,t("updateLastCard"));
notes.push(31,29);
update();
assert.equal(document.querySelector(".mp-toast-info").textContent,t("manualCardUpdating"));
await saved();
assert.equal(document.querySelector(".mp-toast-info"),null);
assert.equal(document.querySelector(".mp-toast-success").textContent,t("manualCardUpdated"));
assert.deepEqual(writes, [{id:31, fields:{Picture:'<img src="clip.jpg">',SentenceAudio:'[sound:clip.mp3]',Sentence:'<b>猫</b>だね（小声） &lt;3 &amp; 4'}}]);
const picture=media.find(x=>x.url.endsWith("/screenshot")).b;
assert.equal(picture.time,23);
assert.equal(picture.text,edited);
const audio=media.find(x=>x.url.endsWith("/audio-to-anki")).b;
assert.deepEqual([audio.start,audio.end,audio.trackIndex,audio.filename],[19,27,"2","synthetic.mp4"]);
assert.ok(editor.active());
notes.push(32);
update();
await saved();
assert.deepEqual(writes.map(note=>note.id),[31,32]);

notes = [];
update();
await failed();
assert.equal(status(),t("manualCardDeckEmpty"));
assert.equal(document.querySelector(".mp-toast-error").textContent,t("manualCardDeckEmpty"));
notes.push(33);
inDeck=false;
update();
await failed();
assert.match(status(),/Fixture/);
inDeck=true;
el("screenshotMode").value="webp";
document.getElementById("mpToastContainer").replaceChildren();
update();
el("resume").click();
assert.equal(editor.active(),false);
await until(()=>document.querySelector(".mp-toast-success"));
assert.equal(document.querySelector(".mp-toast-info"),null);
assert.deepEqual(writes.map(note=>note.id),[31,32,33]);
assert.equal(writes.at(-1).fields.Picture,'<img src="clip.webp">');
assert.equal(writes.at(-1).fields.SentenceAudio,"[sound:clip.mp3]");

await open();
version="changed";
update();
await failed();
assert.equal(status(),t("fragStale"));
assert.equal(writes.length,3);

version="V1";
await open();
failAudio=true;
notes.push(37);
update();
await failed();
assert.equal(el("mineFragment").textContent,t("fragCardRetry"));
failAudio=false;
notes.push(38);
update();
await saved();
assert.deepEqual(writes.map(note=>note.id),[31,32,33,37]);
await open();
lookupFails=true;
update();
await failed();
assert.equal(el("draft").textContent,edited);
assert.equal(el("saveFragment").disabled,false);
lookupFails=false;
update();
update();
await pause(50);
assert.equal(writes.length,4);
assert.ok(requests.every(r=>!r.url.includes("/mining-candidates")));
assert.deepEqual(rejectedUrls,[]);
dom.window.close();
