import { el, coverImage } from "../core/elements.js";
import { formatTime } from "../core/formatters.js";
import { safeWebUrl } from "../core/safe-url.js";
import { lt } from "./library-i18n.js";
import { LibraryPresentation } from "./library-presentation.js";
import { episodeNumber } from "./library-episode-view.js";
import { LibrarySeriesView } from "./library-types.js";

export function createSeriesCard(item: LibrarySeriesView, open: () => Promise<void>, play: () => Promise<void>, reportError: (error: unknown) => void) {
    const card = document.createElement("article");
    card.className = "series-card";
    card.tabIndex = 0;
    card.setAttribute("role", "link");
    card.setAttribute("aria-label", String(item.title));
    card.dataset.seriesId = String(item.id);
    const total = Number(item.episodesCount || 0);
    const completed = Number(item.completedEpisodes || 0);
    const progress = total ? Math.round(completed / total * 100) : 0;
    const status = LibraryPresentation.seriesStatus(item);
    card.dataset.status = status;
    const cover = el("div", "series-cover");
    const action = el("button", "card-action", lt(status === "not-started" ? "startWatching" : status === "watching" ? "continueWatching" : "open"));
    action.type = "button";
    action.addEventListener("click", (event) => {
        event.stopPropagation();
        play().catch(reportError);
    });
    cover.append(coverImage(safeWebUrl(item.coverUrl || ""), String(item.title || "?").slice(0, 1)), action);
    const body = el("div", "series-card-body");
    const state = el("p", "series-state", `${lt(status === "not-started" ? "notStarted" : status)} · `);
    const completedCount = el("span", "", completed);
    completedCount.dataset.completedEpisodes = "";
    const totalCount = el("span", "", total);
    totalCount.dataset.totalEpisodes = "";
    state.append(completedCount, "/", totalCount);
    const progressBar = el("div", "progress-bar");
    const progressFill = el("span");
    progressFill.style.width = `${progress}%`;
    progressBar.append(progressFill);
    body.append(el("h3", "", item.title), state, progressBar);
    if (item.resumeEpisode && status === "watching") {
        const episode = item.resumeEpisode;
        const label = episode.episodeNumber == null ? episodeNumber(episode)
            : lt("episodeLabel", { number: episodeNumber(episode, true) });
        const time = formatTime(item.currentTimeSeconds, "duration");
        body.append(el("p", "continue-note", label + " · " + lt("continueAt", { time })));
    }
    card.append(cover, body);
    card.addEventListener("click", () => { open().catch(reportError); });
    card.addEventListener("keydown", (event) => {
        if ((event.target as HTMLElement).closest("button")) return;
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        open().catch(reportError);
    });
    return card;
}
