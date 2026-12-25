import { apiJson } from "../core/api.js";
import { lt } from "./library-i18n.js";

const levels = {
    clipping: "soundClipping", silent: "soundSilent", quiet: "soundLow",
    pauses: "soundPauses", normal: "soundNormal",
} as const;

export function audioCheckButton(url: string, scene: string): HTMLButtonElement {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button secondary check-audio";
    button.textContent = lt("soundCheck");
    button.setAttribute("aria-live", "polite");
    button.addEventListener("click", async () => {
        button.disabled = true;
        button.textContent = lt("soundChecking");
        try {
            const {response, data} = await apiJson(url, {
                method: "POST", headers: {"Content-Type": "application/json"}, body: scene,
            });
            const level = data.level as keyof typeof levels;
            if (!response.ok || !Object.prototype.hasOwnProperty.call(levels, level)) throw new Error();
            button.textContent = lt(levels[level]) + " · " + lt("soundLevels", data);
            button.title = lt("soundCheck");
        } catch {
            button.textContent = lt("soundRetry");
        } finally {
            button.disabled = false;
        }
    });
    return button;
}
