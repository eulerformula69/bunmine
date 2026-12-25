import { lt } from "./library-i18n.js";

export interface Observation {
    date: string;
    source: string;
    known: number;
    total: number;
    complete: number;
    cues: number;
    episodes: number;
}

const rate = (n: number, d: number) => d ? (100 * n / d).toFixed(1) + "%" : "–";

export function renderHistory(output: HTMLElement, history?: Observation[] | null) {
    if (history === null) {
        const warning = document.createElement("p");
        warning.textContent = lt("historyUnavailable");
        output.append(warning);
        return;
    }
    if (!history?.length) return;
    const details = document.createElement("details");
    details.className = "coverage-history";
    const summary = document.createElement("summary");
    const [current, previous] = history;
    const label = lt("coverageHistory");
    let change = lt("historyFirst");
    if (previous) {
        const delta = 100 * (current.known / current.total - previous.known / previous.total);
        const formatted = new Intl.NumberFormat(document.documentElement.lang || undefined, {
            minimumFractionDigits: 2, maximumFractionDigits: 2, signDisplay: "exceptZero",
        }).format(delta);
        change = current.source === previous.source
            ? formatted + " " + lt("historyPoints")
            : lt("historySource");
    }
    summary.textContent = label + " · " + change;
    const table = document.createElement("table");
    const append = (values: string[], header = false) => {
        const row = table.insertRow();
        for (const value of values) {
            const cell = document.createElement(header ? "th" : "td");
            cell.textContent = value;
            row.append(cell);
        }
    };
    append([lt("historyDate"), lt("coverageTokens"), "i+0", lt("coverageEpisodes")], true);
    const format = new Intl.DateTimeFormat(document.documentElement.lang || undefined,
        { dateStyle: "medium", timeStyle: "short" });
    history.forEach((point, index) => {
        const prior = history[index + 1];
        const changed = prior && prior.source !== point.source;
        append([
            format.format(new Date(point.date)) + (changed ? " · " + lt("historySource") : ""),
            rate(point.known, point.total) + " (" + point.known + "/" + point.total + ")",
            rate(point.complete, point.cues), String(point.episodes),
        ]);
    });
    details.append(summary, table);
    output.append(details);
}
