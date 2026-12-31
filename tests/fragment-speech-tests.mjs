import assert from "node:assert/strict";
import {installDom} from "./dom-environment.mjs";
const dom = installDom();
const {createFragmentRange} = await import("../dist/esm/player/fragment-range.js");
const panel = document.querySelector("#fragment"), video = document.querySelector("video");
const speech = panel.querySelector("#clipSpeech"), bar = panel.querySelector("#clipRange");
Object.defineProperty(video, "duration", {value:100});
let changes=0, fail=false, available=true, calls=[];
globalThis.fetch=async (_,init)=>{
    let b=JSON.parse(init.body); calls.push(b);
    if(b.mode==="speech")return fail ? new Response("",{status:503})
        : Response.json({frameMs:32,speech:Array.from({length:625},(_,i)=>+(i === 17 || (i >= 200 && i < 312)))});
    return Response.json({peaks:[100,300,200],speechAvailable:available});
};
const wait=()=>new Promise(r=>setTimeout(r,25));
const editor=createFragmentRange(panel,video,()=>changes++);
panel.hidden=false; editor.reset(16,24,24); editor.bind({trackIndex:"3",sourceVersion:"test"});
panel.querySelector("details").open=true; await wait();
assert.equal(calls.length,1); assert.equal(speech.hidden,false);assert.equal(speech.getAttribute("aria-pressed"),"false");
const original=bar.querySelector(".clip-mix path").getAttribute("d"), voice=bar.querySelector(".clip-voice path");
speech.click();await wait();
assert.equal(calls.length,2);assert.equal(calls[1].mode,"speech");
assert.deepEqual({...calls[1],mode:undefined},{...calls[0],mode:undefined});
assert.equal(bar.querySelector(".clip-mix path").getAttribute("d"),original);
// Full 10..30 s window. Frame 17 (544..576 ms) misses all 320 column midpoints.
const mask = bar.querySelector("#clipSpeechMask path"), rect = bar.querySelector("#clipSelectionMask rect");
const runs = () => [...mask.getAttribute("d").matchAll(/M([.\d]+),0H([.\d]+)/g)].map(m=>m.slice(1).map(Number));
const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-8, `${a} vs ${b}`);
assert.equal(voice.getAttribute("d"),original);
assert.equal(rect.parentNode.getAttribute("clipPathUnits"),"userSpaceOnUse");
assert.equal(bar.querySelector(".clip-voice").getAttribute("clip-path"),"url(#clipSpeechMask)");
for (const group of [".clip-mix",".clip-voice"]) {
    assert.equal(bar.querySelector(group+" path + path").getAttribute("clip-path"),"url(#clipSelectionMask)");
}
assert.equal(runs().length,2); near(runs()[0][0],544/20000*640);near(runs()[0][1],576/20000*640);
near(runs()[1][0],6400/20000*640);near(runs()[1][1],9984/20000*640);
near(Number(rect.getAttribute("x")),192);near(Number(rect.getAttribute("width")),256);
assert.equal(bar.classList.contains("speech-ready"),true);
panel.querySelector("#clipZoom").click();await wait();assert.equal(calls.length,2);
// Zoom to 15..25 s. Off-screen speech disappears and the same absolute timestamps stay put.
assert.equal(runs().length,1);near(runs()[0][0],1400/10000*640);near(runs()[0][1],4984/10000*640);
near(Number(rect.getAttribute("x")),64);near(Number(rect.getAttribute("width")),512);
speech.click();await wait();assert.equal(voice.getAttribute("d"),"");
speech.click();await wait();assert.equal(calls.length,2);
fail=true;editor.bind({trackIndex:"3",sourceVersion:"next"}); await wait();
assert.equal(calls.length,4);assert.equal(speech.getAttribute("aria-pressed"),"false");
assert.ok(bar.querySelector(".clip-mix path").getAttribute("d").length);assert.equal(voice.getAttribute("d"),"");
available=false;editor.bind({trackIndex:"3",sourceVersion:"no-model"});await wait();
assert.equal(speech.hidden,true);assert.equal(calls.length,5);
assert.equal(changes,0);assert.deepEqual(editor.bounds(),{audioStart:16,audioEnd:24});assert.equal(video.currentTime,0);
dom.window.close();
