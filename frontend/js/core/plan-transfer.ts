const prefix = "bunmine.preparation.plan.";
const legacyFormat = "bunmine-plans-v1";
const exactFormat = "bunmine-plans-v2";

function validate(key: string, value: unknown): asserts value is string {
    if (!key.startsWith(prefix) || !/^\d+$/.test(key.slice(prefix.length)) || typeof value !== "string") {
        throw Error("Invalid plan key");
    }
    const plan = JSON.parse(value);
    const episodeIds = plan?.scope?.episodeIds;
    if (episodeIds !== undefined && (!Array.isArray(episodeIds) || !episodeIds.length ||
        episodeIds.some(id => !Number.isSafeInteger(id) || id < 1) ||
        new Set(episodeIds).size !== episodeIds.length)) throw Error("Invalid plan episode IDs");
    if (!Number.isInteger(plan?.scope?.start) || plan.scope.start < 1 ||
        !Number.isInteger(plan.scope.count) || plan.scope.count < 0 ||
        !Number.isFinite(plan.daily) || plan.daily < 1 || !Array.isArray(plan.selected) ||
        !plan.selected.every((id: unknown) => typeof id === "string")) throw Error("Invalid plan");
}

export function exportPlans(storage: Storage): string {
    const plans: Record<string, string> = {};
    let format = legacyFormat;
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i)!;
        if (!key.startsWith(prefix)) continue;
        const value = storage.getItem(key);
        validate(key, value);
        if (JSON.parse(value).scope.episodeIds) format = exactFormat;
        plans[key] = value;
    }
    return JSON.stringify({ format, plans });
}

export function importPlans(storage: Storage, source: string): void {
    const data = JSON.parse(source);
    if (![legacyFormat, exactFormat].includes(data.format) || !data.plans || typeof data.plans !== "object" || Array.isArray(data.plans)) {
        throw Error("Invalid format");
    }
    const additions = new Map<string, string>();
    for (const [key, value] of Object.entries(data.plans)) {
        validate(key, value);
        const previous = storage.getItem(key);
        if (previous === null) additions.set(key, value);
        else if (previous !== value) throw Error("Conflicting plan");
    }
    const written: string[] = [];
    try {
        for (const [key, value] of additions) {
            storage.setItem(key, value);
            written.push(key);
        }
    } catch (error) {
        for (const key of written) storage.removeItem(key);
        throw error;
    }
}

export function bindPlanTransfer() {
    const file = document.querySelector<HTMLInputElement>("#plansFile");
    const error = document.getElementById("plansError");
    const success = document.getElementById("plansImported");
    if (!file || !error || !success) return;
    document.getElementById("exportPlans")?.addEventListener("click", () => {
        error.hidden = success.hidden = true;
        try {
            const link = document.createElement("a");
            link.href = URL.createObjectURL(new Blob([exportPlans(localStorage)], { type: "application/json" }));
            link.download = "browser-plans.json";
            link.click();
            setTimeout(() => URL.revokeObjectURL(link.href), 1000);
        } catch { error.hidden = false; }
    });
    document.getElementById("importPlans")?.addEventListener("click", () => file.click());
    file.addEventListener("change", async () => {
        const source = file.files?.[0];
        if (!source) return;
        error.hidden = success.hidden = true;
        try {
            importPlans(localStorage, await source.text());
            success.hidden = false;
        } catch { error.hidden = false; }
        file.value = "";
    });
}
