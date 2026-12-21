import { lt } from "./library-i18n.js";
import type { Row, Totals } from "./vocabulary-preparation-model.js";

export function renderPreparationRows(body: HTMLElement, rows: Row[], selected: ReadonlySet<string>, onSelection: (id: string, checked: boolean) => void) {
    for (const row of rows) {
        const tr = document.createElement("tr");
        const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = selected.has(row.id);
        checkbox.setAttribute("aria-label", row.word);
        checkbox.addEventListener("change", () => onSelection(row.id, checkbox.checked));
        const first = tr.insertCell(); first.append(checkbox);
        const word = tr.insertCell();
        const spelling = document.createElement("span"); spelling.className = "preparation-word"; spelling.textContent = row.word; word.append(spelling);
        if (row.reading) {
            const reading = document.createElement("small"); reading.className = "preparation-reading"; reading.textContent = row.reading; word.append(reading);
        }
        if (row.example) {
            const example = document.createElement("details"), label = document.createElement("summary");
            example.className = "preparation-example";
            label.textContent = lt("preparationExample");
            tr.classList.add("preparation-expandable");
            const exampleText = document.createElement("div"); exampleText.className = "preparation-example-text"; exampleText.textContent = row.example;
            example.append(label, exampleText); word.append(example);
            tr.addEventListener("click", event => {
                if (!(event.target as HTMLElement).closest("input, details, button, a")) example.open = !example.open;
            });
        }
        const deckCell = tr.insertCell(), deck = document.createElement("span");
        deck.className = "preparation-deck"; deck.textContent = row.deck.split("::").pop() || row.deck; deck.title = row.deck;
        deckCell.append(deck);
        for (const value of [row.count, row.episodes.length, row.firstEpisode]) tr.insertCell().textContent = String(value);
        body.append(tr);
    }
}

export function renderSimulation(details: HTMLElement, result: Record<string, unknown>) {
    const before = result.before as Totals, after = result.after as Totals;
    const pct = (value: Totals) => value.total ? `${(100 * value.known / value.total).toFixed(1)}%` : "?";
    const heading = document.createElement("p"); heading.textContent = `${lt("preparationSimulation")} ${pct(before)} → ${pct(after)}`;
    details.append(heading);
    const list = document.createElement("ul");
    before.bins.forEach((value, index) => {const li = document.createElement("li"); li.textContent = `i+${index}${index === 5 ? "+" : ""}: ${value} → ${after.bins[index]}`; list.append(li);});
    details.append(list, document.createTextNode(lt("preparationComprehension")));
}

export function renderPreview(details: HTMLElement, result: Record<string, unknown>, onCancel: () => void, onConfirm: () => void) {
    const cards = result.cards as {word: string; deck: string; due: number; targetDue?: number}[];
    const summary = document.createElement("p"); summary.textContent = `${lt("preparationActualCards")} ${cards.length} · ${lt("preparationSkipped")} ${(result.skipped as string[]).length}`;
    const list = document.createElement("ol"); list.className = "preparation-preview-list";
    for (const card of cards) {
        const li = document.createElement("li");
        li.textContent = `${card.word} · ${card.deck} · #${card.due}${card.targetDue === undefined ? "" : ` → #${card.targetDue}`}`;
        list.append(li);
    }
    details.append(summary, list);
    const queuePlan = result.queuePlan as {overlapCount: number; otherDeckOverlapCount: number; alreadyPositioned: boolean} | null;
    if (queuePlan) {
        const policy = document.createElement("p"); policy.textContent = lt("preparationQueuePolicy");
        const overlap = document.createElement("p"); overlap.textContent = lt("preparationQueueOverlap", {same: queuePlan.overlapCount, other: queuePlan.otherDeckOverlapCount});
        details.append(policy, overlap);
        if (queuePlan.alreadyPositioned) details.append(document.createTextNode(lt("preparationAlreadyPositioned")));
    }
    if (result.reason) {
        const reason = document.createElement("p"); reason.className = "preparation-preview-meta"; reason.textContent = String(result.reason); details.append(reason);
    }
    const actions = document.createElement("div"); actions.className = "preparation-preview-actions";
    const cancel = document.createElement("button"); cancel.type = "button"; cancel.className = "button secondary"; cancel.textContent = lt("cancel");
    cancel.addEventListener("click", onCancel); actions.append(cancel);
    if (result.canApply) {
        const confirm = document.createElement("button"); confirm.type = "button"; confirm.className = "button primary";
        confirm.textContent = lt("preparationConfirmReposition");
        confirm.addEventListener("click", () => { confirm.disabled = true; onConfirm(); });
        actions.append(confirm);
    }
    details.append(actions);
}

export function renderApply(details: HTMLElement, result: Record<string, unknown>) {
    const cards = result.cards as {word: string; deck: string; targetDue: number; actualDue: number | null; verified: boolean}[];
    const summary = document.createElement("p");
    summary.textContent = lt(result.status === "applied" ? "preparationRepositionApplied" : "preparationRepositionUncertain", {verified: (result.verified ?? 0) as number, total: cards.length});
    const list = document.createElement("ol");
    for (const card of cards) {
        const li = document.createElement("li");
        li.textContent = `${card.verified ? "✓" : "?"} ${card.word} · ${card.deck} · #${card.actualDue ?? "?"}`;
        list.append(li);
    }
    details.append(summary, list);
    if (result.errorDetail) details.append(document.createTextNode(String(result.errorDetail)));
}
