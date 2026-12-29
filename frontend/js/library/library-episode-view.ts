import { el } from "../core/elements.js";
import { formatTime } from "../core/formatters.js";
import { lt } from "./library-i18n.js";
import { LibraryPresentation } from "./library-presentation.js";
import { LibraryEpisodeView } from "./library-types.js";

export function episodeNumber(episode: LibraryEpisodeView, includeSeason = false) {
    if (includeSeason && episode.episodeNumber != null && (episode.seasonNumber ?? 1) > 1) {
        return `${episode.seasonNumber}×${episode.episodeNumber}`;
    }
    return episode.episodeNumber ?? episode.title ?? "—";
}

export function episodeState(episode: LibraryEpisodeView) {
    if (episode.completed) return lt("watched");
    if (Number(episode.currentTimeSeconds || 0) > 5) return lt("inProgress");
    return lt("notWatched");
}

export function createEpisodeRow(episode: LibraryEpisodeView, toggleEpisodeCompleted: (episode: LibraryEpisodeView, checkbox: HTMLInputElement) => Promise<void>) {
    const row = document.createElement("article");
    row.className = `episode-row${episode.hasVideo ? " clickable" : ""}`;
    const canResume = LibraryPresentation.episodeCanResume(episode);
    const action = canResume ? lt("continueWatching") : lt("open");
    const main = el("div", "episode-main");
    const details = el("p");
    details.append(el("span", "episode-state", episodeState(episode)));
    if (canResume) {
        details.append(` · ${formatTime(episode.currentTimeSeconds, "duration")}`);
        if (Number(episode.durationSeconds) > 0) details.append(` / ${formatTime(episode.durationSeconds, "duration")}`);
    }
    if (!episode.hasSubtitle) details.append(` · ${lt("noJp")}`);
    if (!episode.hasVideo) details.append(` · ${lt("missingVideo")}`);
    main.append(el("h3", "", episode.title || lt("episodeLabel", { number: episodeNumber(episode) })), details);
    const actions = el("div", "episode-actions");
    const label = el("label", "complete-toggle");
    const checkbox = el("input", "episode-completed-checkbox");
    checkbox.type = "checkbox";
    checkbox.checked = Boolean(episode.completed);
    label.append(checkbox, el("span", "", lt("watched")));
    const link = el("a", `button small ${episode.hasVideo ? (canResume ? "primary" : "secondary") : "disabled"}`, action);
    const playerUrl = episode.playerUrl;
    if (playerUrl) link.href = playerUrl;
    actions.append(label, link);
    row.append(el("div", "episode-number", episodeNumber(episode)), main, actions);
    checkbox.addEventListener("click", (event) => event.stopPropagation());
    checkbox.addEventListener("change", () => toggleEpisodeCompleted(episode, checkbox));
    if (episode.hasVideo && playerUrl) row.addEventListener("click", (event) => {
        if (!(event.target as HTMLElement).closest("a,label,button")) location.href = playerUrl;
    });
    return row;
}
