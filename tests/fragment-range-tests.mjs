import assert from "node:assert/strict";
import {installDom} from "./dom-environment.mjs";

const dom = installDom();
const {createFragmentRange} = await import("../dist/esm/player/fragment-range.js");
const panel = document.querySelector("#fragment");
const video = document.querySelector("video");
Object.defineProperty(video,"duration",{value:100});
const bar = panel.querySelector("#clipRange");
const [a,b] = bar.querySelectorAll("[role=slider]");
bar.getBoundingClientRect = () => ({left:0,width:400});
let changes = 0;
const editor = createFragmentRange(panel,video,()=>changes++);
panel.hidden = false;
editor.reset(16,24,24);
const calls = [];
globalThis.fetch = async (url,init) => {
    calls.push([url,JSON.parse(init.body)]);
    return new Response(JSON.stringify({peaks:[1,20,3]}));
};
editor.bind({trackIndex:"3",sourceVersion:"fixture"});
assert.equal(calls.length,0);
panel.querySelector("details").open = true;
await new Promise(resolve=>setTimeout(resolve,30));
assert.equal(calls.length,1);
assert.deepEqual(calls[0],["/fragment-waveform",{trackIndex:"3",sourceVersion:"fixture",start:10,end:30}]);
assert.ok(bar.querySelector("path").getAttribute("d").length>0);
function pointer(type,x,el=bar){
    el.dispatchEvent(new window.PointerEvent(type,{bubbles:true,clientX:x,pointerId:3}));
}
pointer("pointerdown",200);
pointer("pointermove",220);
assert.equal(changes,0);
pointer("pointerup",220);
assert.deepEqual(editor.bounds(),{audioStart:17,audioEnd:25});
pointer("pointerdown",140,a);
pointer("pointermove",200);
pointer("pointercancel",200);
assert.deepEqual(editor.bounds(),{audioStart:17,audioEnd:25});
pointer("pointerdown",300,b);
pointer("pointerup",300);
pointer("pointerdown",240);
assert.deepEqual(editor.bounds(),{audioStart:17,audioEnd:22});
panel.querySelector("#clipZoom").click();
assert.deepEqual(editor.bounds(),{audioStart:17,audioEnd:22});
assert.equal(calls.length,1);
assert.equal(changes,2);
assert.equal(video.currentTime,0);
dom.window.close();
