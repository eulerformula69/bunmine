import { t } from "../core/translate.js";

interface Track { index: string; language: string; codec: string; default: boolean }
interface Streams {
    container: string;
    video: string;
    profile: string;
    tracks: Track[];
    sourceVersion: string;
}

let active: { version?: string; track: () => string | undefined; release: () => void } | undefined;
export const playbackVersion = () => active?.version;
export const selectedAudioTrack = () => active?.track();

export function releasePlaybackSource() {
    active?.release();
    active = undefined;
}

export function monitorPlayback(video: HTMLVideoElement, direct: string, startTime: number) {
    releasePlaybackSource();
    const open = document.getElementById("openSource");
    if (!open) return;
    const controller = new window.AbortController();
    const { signal } = controller;
    const dialog = document.createElement("dialog");
    dialog.id = "playbackSource";
    dialog.onclick = event => event.stopPropagation();
    dialog.onkeydown = event => event.stopPropagation();
    dialog.setAttribute("aria-label", t("sourceTitle"));
    const description = document.createElement("strong");
    const status = document.createElement("p");
    status.setAttribute("role", "status");
    const tracks = document.createElement("select");
    tracks.id = "sourceTrack";
    tracks.setAttribute("aria-label", t("sourceTrack"));
    tracks.hidden = true;
    const retry = document.createElement("button");
    const copy = document.createElement("button");
    copy.id = "prepareCopy";
    copy.disabled = true;
    const close = document.createElement("button");
    dialog.append(description, status, tracks, copy, retry, close);
    (video.parentElement || document.body).append(dialog);
    open.hidden = false;
    open.title = t("sourceTitle");
    open.setAttribute("aria-label", open.title);
    retry.textContent = t("sourceDirect");
    copy.textContent = t("sourceCopy");
    close.textContent = t("sourceClose");

    let info: Streams | undefined;
    let remux = false;
    let mapped: string | undefined;
    let resume = startTime;
    let busy = false;
    let issue = "";

    function currentTrack() {
        if (remux) return mapped;
        const native = (video as HTMLVideoElement & {audioTracks?: ArrayLike<{enabled: boolean}>}).audioTracks;
        const position = Array.from(native || []).findIndex(track => track.enabled);
        if (native?.length === info?.tracks.length && position >= 0) return info?.tracks[position]?.index;
        return (info?.tracks.find(track => track.default) ?? info?.tracks[0])?.index;
    }
    active = {
        track: currentTrack,
        release() {
            controller.abort();
            dialog.remove();
            if (open) open.hidden = true;
        }
    };

    function show(message: string) {
        status.textContent = message;
        if (!dialog.open) dialog.showModal();
    }

    async function inspect() {
        try {
            const response = await fetch(direct + "/streams", { signal, cache: "no-store" });
            if (!response.ok) {
                description.textContent = t("sourceProbe") + " (HTTP " + response.status + ")";
                return;
            }
            const result: Streams = await response.json();
            if (signal.aborted || !active || !result.tracks) return;
            info = result;
            active.version = info.sourceVersion;
            description.textContent = [info.container.toUpperCase(), info.video, info.profile].join(" · ");
            tracks.replaceChildren();
            for (const track of info.tracks) {
                const option = document.createElement("option");
                option.textContent = "#" + track.index + " · " + track.language + " · " + track.codec;
                option.value = track.index;
                tracks.append(option);
            }
            tracks.hidden = !info.tracks.length;
            tracks.value = currentTrack() ?? "";
            copy.disabled = false;
        } catch {
            description.textContent = t("sourceNetwork");
        }
    }

    function change(url: string, track?: string) {
        if (video.readyState >= 1) resume = video.currentTime;
        remux = url !== direct;
        mapped = track;
        issue = "";
        dialog.close();
        video.addEventListener("loadedmetadata", () => {
            if (resume < video.duration) video.currentTime = resume;
        }, { signal, once: true });
        video.src = url;
        video.load();
    }

    copy.onclick = async () => {
        if (!info || busy) return;
        busy = copy.disabled = retry.disabled = tracks.disabled = true;
        status.textContent = t("sourcePreparing");
        try {
            const trackIndex = tracks.value || undefined;
            const response = await fetch(direct + "/remux", {
                signal, method: "POST", headers: { "Content-Type": "application/json" },
                body: JSON.stringify({sourceVersion: info.sourceVersion, trackIndex})
            });
            if (signal.aborted) return;
            if (!response.ok) {
                status.textContent = t("sourceIncompatible") + " (HTTP " + response.status + ")";
                return;
            }
            const {url} = await response.json();
            if (!signal.aborted) change(url, trackIndex);
        } catch {
            status.textContent = t("sourceNetwork");
        } finally {
            busy = copy.disabled = retry.disabled = tracks.disabled = false;
        }
    };
    close.onclick = () => dialog.close();
    retry.onclick = () => {
        if (!info) void inspect();
        change(direct);
    };
    open.addEventListener("click", () => {
        if (!info) void inspect();
        show(busy ? t("sourcePreparing") : issue || (remux ? t("sourceCopied") : t("sourceOriginal")));
    }, { signal });
    function failure() {
        const code = video.error?.code;
        issue = code === 2 ? t("sourceNetwork") : remux ? t("sourceIncompatible")
            : code === 3 ? t("sourceDecode") : t("sourceUnsupported");
        show(issue);
        const failed = video.src;
        void fetch(failed, {signal, method: "HEAD", cache: "no-store"}).then(response => {
            if (issue && !busy && !response.ok && video.src === failed) {
                status.textContent = t("sourceProbe") + " (HTTP " + response.status + ")";
            }
        }).catch(() => {
            if (issue && !busy && video.src === failed) status.textContent = t("sourceNetwork");
        });
    }
    video.addEventListener("error", failure, { signal });
    video.addEventListener("play-rejected", () => {
        if (!video.error) show(t("sourceGesture"));
    }, { signal });
    video.addEventListener("playing", () => {
        if (issue && !busy) dialog.close();
        issue = "";
    }, { signal });
    if (video.error) failure(); // bootstrap may already have received the error.
    void inspect();
}
