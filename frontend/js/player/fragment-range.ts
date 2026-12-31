import { t } from "../core/translate.js";
import { getCurrentVideoPayload } from "../video/media-payload.js";
import type { FragmentResult } from "./fragment-api.js";

type Pair = [number, number];
const clamp = (x: number, min: number, max: number) => Math.min(max, Math.max(min, x));
const snap = (ms: number) => Math.round(ms / 50) * 50;
function stamp(ms: number) {
    return Math.floor(ms / 60000) + ":" + String(Math.floor(ms / 1000) % 60).padStart(2, "0")
        + "." + String(ms % 1000).padStart(3, "0");
}

export function createFragmentRange(panel: HTMLElement, video: HTMLVideoElement, changed: () => void) {
    const details = panel.querySelector("details")!;
    const bar = panel.querySelector<HTMLElement>("#clipRange")!;
    const handles = Array.from(bar.querySelectorAll<HTMLElement>("[role=slider]"));
    const outputs = panel.querySelectorAll("output");
    const hint = panel.querySelector<HTMLElement>("#clipHint")!;
    const anchor = bar.querySelector<HTMLElement>(".clip-anchor")!;
    const head = bar.querySelector<HTMLElement>(".clip-playhead")!;
    const zoom = panel.querySelector<HTMLButtonElement>("#clipZoom")!;
    let windowMs: Pair = [0, 1];
    let view: Pair = windowMs;
    let selection: Pair = [0, 0];
    let marker = 0;
    let armed = -1;
    let drag: { id: number; edge: number; x: number; initial: Pair; moved: boolean } | undefined;
    let source: FragmentResult | undefined;
    let pending: AbortController | undefined;
    let cache: { key: string; peaks: number[] } | undefined;
    let unavailable = false;
    const percent = (ms: number) => 100 * (ms - view[0]) / (view[1] - view[0]) + "%";

    function draw(peaks: number[]) {
        const [start, end] = windowMs;
        const scale = Math.max(1, ...peaks);
        const index = (x: number) => Math.floor(peaks.length * (view[0] - start + x / 320 * (view[1] - view[0])) / (end - start));
        let path = "";
        for (let x = 0; peaks.length && x < 320; x++) {
            const first = index(x);
            const peak = Math.max(0, ...peaks.slice(first, Math.max(first + 1, index(x + 1))));
            const height = Math.max(0.5, Math.round(30 * Math.sqrt(peak / scale)));
            path += "M" + (2*x+1) + "," + (33-height) + "v" + 2*height;
        }
        bar.querySelectorAll("path").forEach(el => el.setAttribute("d", path));
    }

    async function load() {
        pending?.abort();
        unavailable = false;
        draw([]);
        if (!source || !details.open || panel.hidden) return;
        const { trackIndex, sourceVersion } = source;
        const key = JSON.stringify({ ...getCurrentVideoPayload(), trackIndex, sourceVersion,
            start: windowMs[0]/1000, end: windowMs[1]/1000 });
        if (cache?.key === key) return draw(cache.peaks);
        const job = pending = new AbortController();
        try {
            const response = await fetch("/fragment-waveform", {
                method: "POST", signal: job.signal, headers: { "Content-Type": "application/json" }, body: key
            });
            if (!response.ok) throw new Error();
            const { peaks } = await response.json();
            if (job.signal.aborted) return;
            if (!Array.isArray(peaks) || !peaks.length || peaks.length > 1200) throw new Error();
            cache = { key, peaks };
            draw(peaks);
        } catch {
            if (!job.signal.aborted) {
                unavailable = true;
                paint();
            }
        }
    }

    function limits(edge: number): Pair {
        return edge === 0
            ? [Math.max(view[0], selection[1]-15000), selection[1]-250]
            : [selection[0]+250, Math.min(view[1], selection[0]+15000)];
    }
    function playhead() {
        const time = video.currentTime * 1000;
        head.hidden = video.paused || time < view[0] || time > view[1];
        head.style.left = percent(time);
    }
    function paint() {
        const [a,b] = selection;
        const factor = (windowMs[1]-windowMs[0])/(view[1]-view[0]);
        zoom.textContent = view === windowMs ? "＋" : "− " + factor.toFixed(1) + "×";
        bar.style.setProperty("--start", percent(a));
        bar.style.setProperty("--end", percent(b));
        bar.classList.toggle("tight", (b-a)*bar.clientWidth/(view[1]-view[0]) < 32);
        handles.forEach((handle,i) => {
            handle.toggleAttribute("data-armed", armed === i);
            const [min,max] = limits(i);
            handle.setAttribute("aria-valuemin", String(min/1000));
            handle.setAttribute("aria-valuemax", String(max/1000));
            handle.setAttribute("aria-valuenow", String(selection[i]/1000));
            handle.setAttribute("aria-valuetext", stamp(selection[i]));
            outputs[i].value = stamp(selection[i]);
        });
        anchor.hidden = marker < view[0] || marker > view[1];
        anchor.style.left = percent(marker);
        playhead();
        hint.textContent = t(armed >= 0 ? "clipArm" : unavailable ? "clipUnavailable" : "clipHint");
        panel.querySelector("#fragmentTitle")!.textContent = t("fragTitle", { length: (b-a)/1000 });
    }
    function commit(previous: Pair) {
        paint();
        if (selection.some((v,i) => previous[i] !== v)) changed();
    }
    function adjust(edge: number, ms: number) {
        const previous: Pair = [...selection];
        selection[edge] = clamp(ms, ...limits(edge));
        commit(previous);
    }
    function cancelDrag() {
        if (drag) selection = drag.initial;
        drag = undefined;
        armed = -1;
        paint();
    }
    bar.onpointerdown = e => {
        if (e.button !== 0 || drag) return;
        const edge = handles.indexOf(e.target as HTMLElement);
        const rect = bar.getBoundingClientRect();
        const point = view[0] + (e.clientX-rect.left)/rect.width*(view[1]-view[0]);
        if (edge < 0 && (armed >= 0 || point < selection[0] || point > selection[1])) {
            const i = armed >= 0 ? armed : point < selection[0] ? 0 : 1;
            armed = -1;
            adjust(i, snap(point));
            return;
        }
        armed = -1;
        drag = { id:e.pointerId, edge, x:e.clientX, initial:[...selection], moved:false };
        handles[edge]?.focus({ preventScroll:true });
        bar.setPointerCapture?.(e.pointerId);
        paint();
    };
    bar.onpointermove = e => {
        if (!drag || drag.id !== e.pointerId) return;
        const dx = e.clientX-drag.x;
        if (!drag.moved && Math.abs(dx) < 3) return;
        drag.moved = true;
        const delta = snap(dx/bar.getBoundingClientRect().width*(view[1]-view[0]));
        const { initial, edge } = drag;
        if (edge >= 0) selection[edge] = clamp(initial[edge]+delta, ...limits(edge));
        else {
            const shift = clamp(delta, view[0]-initial[0], view[1]-initial[1]);
            selection = [initial[0]+shift, initial[1]+shift];
        }
        paint();
    };
    bar.onpointerup = e => {
        if (!drag || drag.id !== e.pointerId) return;
        const previous = drag.initial;
        if (!drag.moved) armed = drag.edge;
        drag = undefined;
        commit(previous);
    };
    bar.onlostpointercapture = bar.onpointercancel = e => {
        if (drag?.id === e.pointerId) cancelDrag();
    };
    window.addEventListener("blur", () => { if (drag) cancelDrag(); });
    handles.forEach((handle,i) => handle.onkeydown = e => {
        if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        armed = -1;
        adjust(i, selection[i] + (/Right|Up/.test(e.key) ? 1 : -1)*(e.shiftKey ? 500 : 50));
    });
    panel.addEventListener("keydown", e => {
        if (e.key === "Escape" && (drag || armed >= 0)) {
            e.preventDefault();
            cancelDrag();
        }
    });
    zoom.onclick = () => {
        cancelDrag();
        const width = Math.min(windowMs[1]-windowMs[0], Math.max(Math.ceil((windowMs[1]-windowMs[0])/2),selection[1]-selection[0]+1000));
        const start = clamp(Math.floor((selection[0]+selection[1]-width)/2), windowMs[0], windowMs[1]-width);
        view = view === windowMs ? [start,start+width] : windowMs;
        zoom.setAttribute("aria-pressed", String(view !== windowMs));
        paint();
        void load();
    };
    details.ontoggle = () => {
        if (panel.hidden) return;
        cancelDrag();
        void load();
    };
    for (const event of ["play","pause","timeupdate"]) video.addEventListener(event, () => {
        if (!panel.hidden && details.open) playhead();
    });
    new ResizeObserver(() => { if (details.open && !panel.hidden) paint(); }).observe(bar);
    return {
        reset(start: number, end: number, time: number) {
            drag = undefined;
            armed = -1;
            source = undefined;
            marker = Math.round(time*1000);
            selection = [Math.round(start*1000),Math.round(end*1000)];
            windowMs = [Math.max(0,selection[0]-6000), Math.min(Math.round(video.duration*1000),selection[1]+6000)];
            view = windowMs;
            handles[0].setAttribute("aria-label",t("fragStart"));
            handles[1].setAttribute("aria-label",t("fragEnd"));
            zoom.title = t("clipZoom");
            zoom.setAttribute("aria-pressed","false");
            paint();
            void load();
        },
        bind(data?: FragmentResult) {
            source = data;
            void load();
        },
        bounds() {
            const [a,b] = drag?.initial ?? selection;
            return {audioStart:a/1000, audioEnd:b/1000};
        }
    };
}
