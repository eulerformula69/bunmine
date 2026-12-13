import { el } from "../core/elements.js";
import { librarySelectEpisodeSubtitle } from "./library-api.js";
import { lt } from "./library-i18n.js";
import { LibraryEpisodeView,LibrarySeriesView,SubtitleCandidate,SubtitleEpisodeSelection } from "./library-types.js";
import { createLibrarySearchModal } from "./search-modal.js";

import { LibraryTranslate } from "./library-presentation.js";

import { ApiPayload,LibraryMutationResponse } from "../types/api.js";

export interface LibrarySubtitleControllerOptions {
    modal: HTMLElement;
    title: HTMLElement;
    subtitle: HTMLElement;
    searchInput: HTMLInputElement;
    searchButton: HTMLButtonElement;
    results: HTMLElement;
    getSeries: () => LibrarySeriesView | null;
    translate: LibraryTranslate;
    escapeHtml: (value: unknown) => string;
    formatBytes: (value: unknown) => string;
    search: (episodeId: string | number, query: string) => Promise<{ response: Response; data: ApiPayload }>;
    select: (episodeId: string | number, payload: Record<string, unknown>) => Promise<{ response: Response; data: ApiPayload }>;
    refreshRow?: (episode: LibraryEpisodeView, row: HTMLElement) => void;
    refreshSeriesStatus: () => void;
    reportError?: (message: string) => void;
}

export function createLibrarySubtitleController(options: LibrarySubtitleControllerOptions) {
    const t = options.translate;
    const controller = createLibrarySearchModal<SubtitleEpisodeSelection, SubtitleCandidate>(options, {
        describe: ({episode}) => ({id: episode.id, query: options.getSeries()?.title || "",
            title: t(episode.hasSubtitle ? "changeJapaneseSubtitles" : "findJapaneseSubtitles"),
            subtitle: `${options.getSeries()?.title} · ${t("episodeLabel", {number: episode.episodeNumber ?? "?"})}`}),
        render(result) {
            const item = document.createElement("button");
            item.type = "button";
            item.className = "subtitle-result-item";
            const meta = [result.entryTitle, result.extension, options.formatBytes(result.sizeBytes),
                result.lastModified ? String(result.lastModified).slice(0, 10) : null]
                .filter(Boolean).join(" · ");
            item.innerHTML = `<div class="cover-result-info">
                <div class="cover-result-title">${options.escapeHtml(result.filename || t("untitledSubtitle"))}</div>
                <div class="cover-result-meta">${options.escapeHtml(meta)}</div>
            </div>`;

            return item;
        },
        payload: result => ({source: result.source, entryId: result.entryId, filename: result.filename, downloadUrl: result.downloadUrl}),
        saved({episode,row},data) {
            episode.hasSubtitle = true;
            episode.subtitleFileId = (data as LibraryMutationResponse & { subtitleFileId?: number | null }).subtitleFileId;
            episode.linkStatus = episode.hasVideo ? "linked" : "partial";
            const button = row.querySelector(".subtitle-file-action");
            if (button) button.textContent = t("changeJpSubs");
            if (typeof data.subtitleFilename === "string") episode.subtitleFilename = data.subtitleFilename;
            const filename = row.querySelector(".subtitle-filename");
            if (filename) filename.textContent = episode.subtitleFilename || t("subtitlesYes");
            if (episode.subtitleFileId && episode.subtitleFilename) {
                const files = episode.subtitleFiles ||= [];
                const id = episode.subtitleFileId;
                if (!files.some(file => file.id === id)) files.push({id, filename: episode.subtitleFilename});
            }
            options.refreshRow?.(episode, row);
            options.refreshSeriesStatus();

        },
        empty: "noDirectSubtitles", searching: "searchingJimaku", searchError: "subtitleSearchFailed",
        saveError: "couldNotSaveSubtitle", initialHint: "subtitleQueryHint"
    });
    return {...controller, async open(episode: LibraryEpisodeView, row: HTMLElement) {
        if (options.getSeries()) await controller.open({episode,row});
    }};
}

export function subtitleControl(episode: LibraryEpisodeView, showError: (error: unknown) => void, onChange?: () => void) {
    const files = episode.subtitleFiles || [];
    const name = episode.hasSubtitle ? episode.subtitleFilename || lt("subtitlesYes") : lt("missingSubtitles");
    if (files.length < 2 || episode.isIgnored || !episode.hasVideo) return el("p", "subtitle-filename", name);

    const control = files.length === 2 ? document.createElement("button") : document.createElement("select");
    control.className = "button small local-subtitle";
    control.setAttribute("aria-label", lt("selectLocalSubtitle") + " · " + name);

    async function choose(fileId: number) {
        control.disabled = true;
        try {
            const {response, data} = await librarySelectEpisodeSubtitle(episode.id, {subtitleFileId: fileId});
            if (!response.ok || data.error) throw new Error(lt("couldNotSaveSubtitle"));
            episode.subtitleFileId = fileId;
            episode.subtitleFilename = files.find(file => file.id === fileId)?.filename;
            const updated = subtitleControl(episode, showError, onChange);
            control.replaceWith(updated);
            onChange?.();
            if (document.activeElement === document.body) updated.focus({preventScroll: true});
        } catch (error) {
            control.value = String(episode.subtitleFileId);
            control.disabled = false;
            showError(error);
        }
    }

    if (control.tagName === "BUTTON") {
        const other = files.find(file => file.id !== episode.subtitleFileId)!;
        control.setAttribute("type", "button");
        control.textContent = "⇄ " + name;
        control.title = lt("selectLocalSubtitle") + " · " + other.filename;
        control.addEventListener("click", () => choose(other.id));
    } else {
        for (const file of files) {
            const option = el("option", "", file.filename);
            option.value = String(file.id);
            control.append(option);
        }
        control.value = String(episode.subtitleFileId);
        control.title = name;
        control.addEventListener("change", () => choose(Number(control.value)));
    }
    return control;
}
