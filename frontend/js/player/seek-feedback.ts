import { state } from "../core/state.js";
import { t } from "../core/translate.js";

type SeekKind = "seconds" | "subtitle" | "restart";

let previous: SeekKind | undefined;
let total = 0;
let lastTime = 0;
let timer: number | undefined;


function label(kind: SeekKind, amount: number): string {
    if (kind === "restart") return t("seekRestart");
    const count = Math.abs(amount);
    const n = (amount < 0 ? "−" : "+") + count.toLocaleString(state.currentLang, {
        maximumFractionDigits: 2,
    });
    if (kind === "seconds") return t("seekSeconds", { n });
    const plural = new Intl.PluralRules(state.currentLang).select(count);
    if (plural === "one") return t("seekLine", { n });
    return t(plural === "few" ? "seekLinesFew" : "seekLines", { n });
}

export function showSeekFeedback(kind: SeekKind, amount: number): void {
    const badge = document.getElementById("seekFeedback");
    if (!badge) return;
    const now = performance.now();
    const repeat = previous === kind && now - lastTime < 650 && Math.sign(amount) === Math.sign(total);
    total = repeat ? total + amount : amount;
    lastTime = now;
    previous = kind;
    badge.classList.toggle("backward", amount < 0);
    badge.classList.toggle("subtitle", kind !== "seconds");
    badge.querySelector("span")!.textContent = label(kind, total);
    badge.hidden = false;
    badge.classList.remove("fading");
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
        badge.classList.add("fading");
        timer = window.setTimeout(() => {
            badge.hidden = true;
        }, 260);
    }, 670);
}
