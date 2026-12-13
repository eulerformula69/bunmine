import { el } from "../core/elements.js";
import { librarySelectSeriesSubtitles } from "./library-api.js";
import { lt } from "./library-i18n.js";
import type { LibraryEpisodeView } from "./library-types.js";

type Track = NonNullable<LibraryEpisodeView["subtitleFiles"]>[number];

function trackLabel(filename: string, video: string) {
    const parts = filename.split(/[\\/]/);
    const name = parts.pop()!;
    const videoParts = video.split(/[\\/]/);
    const stem = videoParts.pop()!.replace(/\.[^.]+$/, "");
    const folder = parts.join("/") === videoParts.join("/") ? lt("videoFolder") : parts.join("/") || ".";
    const format = name.split(".").pop()!.toUpperCase();
    const base = name.replace(/\.[^.]+$/, "");
    const suffix = stem && base.startsWith(stem + ".") ? base.slice(stem.length + 1)
        : base.match(/[._ -](ja|jp|jpn|jap|ru|rus|en|eng|zh|chi|chs|cht)$/i)?.[1];
    const detail = suffix && !folder.toLowerCase().split(/\W+/).includes(suffix.toLowerCase()) ? suffix : "";
    return [folder, detail, format === "IDX" ? "VobSub" : format].filter(Boolean).join(" · ");
}

export function seriesSubtitleButtons(
    seriesId: number, episodes: LibraryEpisodeView[], list: HTMLElement,
    refresh: () => void, showError: (error: unknown) => void
) {
    const playable = episodes.filter(ep => ep.hasVideo && !ep.isIgnored);
    const groups = new Map<string, Map<LibraryEpisodeView, Track>>();
    for (const episode of playable) {
        const unique = new Map<string, Track | null>();
        for (const file of episode.subtitleFiles || []) {
            const label = trackLabel(file.filename, episode.videoFilename || "");
            unique.set(label, unique.has(label) ? null : file);
        }
        for (const [label, file] of unique) {
            if (!file) continue;
            if (!groups.has(label)) groups.set(label, new Map());
            groups.get(label)!.set(episode, file);
        }
    }

    const bar = el("div", "file-actions series-subtitles");
    bar.append(el("strong", "", lt("seriesSubtitles")));
    for (const [label, tracks] of groups) {
        if (tracks.size < 2 || ![...tracks.keys()].some(ep => (ep.subtitleFiles?.length || 0) > 1)) continue;
        const selected = [...tracks].every(([ep, file]) => ep.subtitleFileId === file.id);
        const button = el("button", "button small", label + " (" + tracks.size + "/" + playable.length + ")");
        button.type = "button";
        button.setAttribute("aria-pressed", String(selected));
        button.addEventListener("click", async () => {
            if (selected || list.inert) return;
            list.inert = true;
            try {
                const ids = [...tracks.values()].map(file => file.id);
                const {response, data} = await librarySelectSeriesSubtitles(seriesId, ids);
                if (!response.ok || data.error) throw new Error(lt("seriesSubtitleFailed"));
                for (const [episode, file] of tracks) {
                    episode.subtitleFileId = file.id;
                    episode.subtitleFilename = file.filename;
                }
                if (list.contains(bar)) refresh();
            } catch (error) {
                showError(error);
            } finally {
                list.inert = false;
            }
        });
        bar.append(button);
    }
    return bar.childElementCount > 1 ? bar : null;
}
