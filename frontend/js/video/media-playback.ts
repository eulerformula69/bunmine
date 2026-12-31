import { logger } from "../core/logger.js";
export async function playMedia(
    media: HTMLMediaElement,
    reportError: (error: unknown) => void = (error) => logger.error("Media playback failed:", error)
): Promise<void> {
    try { await media.play(); }
    catch (error) {
        // A later pause or source change normally cancels a pending play request.
        if ((error as { name?: string })?.name !== "AbortError") reportError(error);
    }
}

export function seekGlobally(video: HTMLVideoElement, target: number): void {
    video.dispatchEvent(new Event("global-seek"));
    video.currentTime = Math.max(0, Number.isFinite(video.duration) ? Math.min(target, video.duration) : target);
}
