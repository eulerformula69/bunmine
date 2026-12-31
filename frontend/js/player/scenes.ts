import { t } from "../core/translate.js";
import { apiJson, getApiErrorMessage } from "../core/api.js";
import { requestId } from "../core/request-id.js";
import { state } from "../core/state.js";
import { getCurrentSubtitle } from "../subtitles/timing.js";
import { playbackVersion, selectedAudioTrack } from "../video/playback-source.js";
import type { bindFragment } from "./fragment.js";
import { showToast } from "./ui.js";

interface Scene {
    id: string;
    videoFileId: number;
    sourceVersion: string;
    trackIndex?: string;
    startMs: number;
    endMs: number;
    text: string;
}
interface Bookmark extends Scene {
    episodeId: number;
    label: string;
    done: boolean;
}

async function scenes(method = "GET", body?: unknown, id = "") {
    const { response, data } = await apiJson<{ok?: boolean; items?: Bookmark[]}>("/api/scenes" + id, {
        method, body: JSON.stringify(body), headers: {"Content-Type":"application/json"},
        signal: AbortSignal.timeout(15000)
    });
    if (!response.ok || !data.ok) throw new Error(getApiErrorMessage(data));
    return data.items ?? [];
}

function action(label: string, handler: () => void) {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = handler;
    return button;
}

function failure(error: unknown) {
    showToast(error instanceof TypeError || error instanceof DOMException
        ? t("sceneOffline")
        : (error as Error).message, "error", 6000);
}

export function bindScenes(video: HTMLVideoElement, fragment: ReturnType<typeof bindFragment>) {
    const save = document.querySelector<HTMLButtonElement>("#saveScene");
    const open = document.querySelector<HTMLButtonElement>("#openScenes");
    if (!save || !open) return;
    const pending = new Map<string, Scene>();
    const storageKey = "bunmine.scenes.pending";
    try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey) || "[]");
        for (const scene of saved) pending.set(scene.id, scene);
    } catch { /* Storage is optional on restricted browsers. */ }
    function persist() {
        try {
            sessionStorage.setItem(storageKey, JSON.stringify([...pending.values()]));
        } catch { /* The current page can still retry. */ }
    }
    const dialog = document.createElement("dialog");
    dialog.id = "sceneQueue";
    dialog.setAttribute("aria-labelledby", "sceneHeading");
    dialog.onkeydown = event => event.stopPropagation();
    const list = document.createElement("section");
    const heading = document.createElement("strong");
    heading.id = "sceneHeading";
    const close = action("", () => dialog.close());
    dialog.append(heading, close, list);
    document.body.append(dialog);

    async function send(scene: Scene) {
        pending.set(scene.id, scene);
        persist();
        save!.disabled = true;
        try {
            await scenes("POST", scene);
            pending.delete(scene.id);
            persist();
            showToast(t("sceneSaved"), "info", 3000);
        } catch (error) {
            failure(error);
        } finally {
            save!.disabled = false;
            if (dialog.open) void refresh();
        }
    }

    save.onclick = () => {
        const clip = fragment.sceneClip();
        const version = clip?.sourceVersion ?? playbackVersion();
        const videoFileId = Number(state.currentLibraryVideoFileId);
        if (!videoFileId || !version || !Number.isFinite(video.duration) || video.duration < 0.25) {
            showToast(t("sceneWait"), "error");
            return;
        }
        const cue = clip ? undefined : getCurrentSubtitle();
        const time = video.currentTime;
        const end = Math.min(video.duration, Math.max(0.25, clip?.audioEnd ??
            (cue ? Math.min(time + 14, cue.end + state.globalSubDelay) : time)));
        const start = Math.max(0, end - 15, Math.min(end - 0.25, clip?.audioStart ??
            (cue ? cue.start + state.globalSubDelay : end - 8)));
        void send({
            id: requestId(), videoFileId, sourceVersion: version,
            startMs: Math.round(start * 1000), endMs: Math.round(end * 1000),
            text: clip?.text ?? cue?.text ?? "",
            trackIndex: clip?.trackIndex ?? selectedAudioTrack()
        });
    };

    function review(item: Bookmark) {
        if (item.episodeId !== Number(state.currentLibraryEpisodeId)) {
            location.assign("/player.html?episodeId=" + item.episodeId + "&scene=" + item.id);
            return;
        }
        dialog.close();
        if (item.videoFileId !== Number(state.currentLibraryVideoFileId) || item.endMs > Math.round(video.duration * 1000)) {
            showToast(t("sceneChanged"), "error");
            return;
        }
        fragment.reviewScene({...item, trackIndex: item.trackIndex ?? null});
    }

    function row(item: Bookmark) {
        const line = document.createElement("article");
        const time = Math.floor(item.startMs / 1000);
        const stamp = Math.floor(time / 60) + ":" + String(time % 60).padStart(2, "0");
        const label = [item.label, stamp, item.trackIndex ? "№ " + item.trackIndex : t("sceneAudio"), item.text]
            .filter(Boolean).join(" · ");
        line.append(action(label, () => review(item)), action(item.done ? t("sceneRestore") : t("sceneDone"), async () => {
            try {
                await scenes("PUT", {done: !item.done}, "/" + item.id);
                await refresh();
            } catch (error) { line.append(t("sceneFailed")); }
        }));
        return line;
    }

    async function refresh() {
        list.replaceChildren();
        for (const scene of pending.values()) {
            list.append(action(t("sceneRetry") + (scene.text || new Date(scene.startMs).toISOString().slice(11,19)), () => void send(scene)));
        }
        const status = document.createElement("p");
        list.append(status);
        status.textContent = t("sceneLoading");
        try {
            const items = await scenes();
            status.textContent = items.length ? t("scenePending") + items.filter(item => !item.done).length : t("sceneEmpty");
            const done = document.createElement("details");
            const summary = document.createElement("summary");
            summary.textContent = t("sceneDone");
            done.append(summary);
            if (!status.isConnected) return;
            for (const item of items) {
                if (item.done) done.append(row(item));
                else list.append(row(item));
            }
            if (done.childElementCount > 1) list.append(done);
        } catch {
            status.replaceChildren(action(t("sceneReconnect"), refresh));
        }
    }
    open.onclick = () => {
        video.pause();
        (document.fullscreenElement ?? document.body).append(dialog);
        heading.textContent = t("sceneTitle");
        close.textContent = t("sourceClose");
        dialog.showModal();
        void refresh();
    };
    const key = new URLSearchParams(window.location.search).get("scene");
    if (key) video.addEventListener("loadeddata", async () => {
        try {
            const item = (await scenes()).find(entry => entry.id === key);
            if (item && item.episodeId === Number(state.currentLibraryEpisodeId)) review(item);
            else showToast(t("sceneMissing"), "error");
        } catch (error) { failure(error); }
    }, {once: true});
}
