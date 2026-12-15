import { el } from "../core/elements.js";
import { lt } from "./library-i18n.js";
import { LibraryEpisodeView } from "./library-types.js";
import { episodeNumber } from "./library-episode-view.js";
import { subtitleControl } from "./library-subtitle-controller.js";

interface FileRowActions {
    showError: (error: unknown) => void;
    refreshSubtitleButtons: () => void;
    openSubtitle: (episode: LibraryEpisodeView, row: HTMLElement) => void;
    toggleEpisodeIgnored: (episode: LibraryEpisodeView, button: HTMLButtonElement) => Promise<void>;
    deleteMissingEpisode: (episode: LibraryEpisodeView) => Promise<void>;
}

export function createFileRow(episode: LibraryEpisodeView, handlers: FileRowActions) {
    const row = document.createElement("article");
    row.className = "file-row";
    const details = el("div");
    details.append(el("h3", "", episode.isIgnored ? lt("notAnEpisode") : lt("episodeLabel", { number: episodeNumber(episode) })),
        el("p", "", episode.videoFilename || lt("missingVideo")),
        subtitleControl(episode, handlers.showError, handlers.refreshSubtitleButtons));
    const actions = el("div", "file-actions");
    const subtitleButton = el("button", "button small subtitle-file-action", episode.hasSubtitle ? lt("changeJpSubs") : lt("findJpSubs"));
    subtitleButton.type = "button";
    subtitleButton.disabled = !episode.hasVideo;
    subtitleButton.addEventListener("click", () => handlers.openSubtitle(episode, row));
    const ignoreButton = el("button", "button small ignore-episode-btn", lt(episode.isIgnored ? "countAsEpisode" : "notAnEpisode"));
    ignoreButton.type = "button";
    ignoreButton.setAttribute("aria-pressed", String(Boolean(episode.isIgnored)));
    ignoreButton.title = lt("notAnEpisodeHint");
    ignoreButton.addEventListener("click", () => handlers.toggleEpisodeIgnored(episode, ignoreButton));
    if (!episode.isIgnored) actions.append(subtitleButton);
    actions.append(ignoreButton);
    if (!episode.hasVideo && !episode.hasSubtitle) {
        const deleteButton = el("button", "button small danger delete-missing-episode-btn", lt("deleteMissingEpisode"));
        deleteButton.type = "button";
        deleteButton.addEventListener("click", () => handlers.deleteMissingEpisode(episode));
        actions.append(deleteButton);
    }
    row.append(details, actions);
    return row;
}
