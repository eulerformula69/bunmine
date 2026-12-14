import type { SubtitleLayout, SubtitleWritingMode } from "./model.js";

export function assWritingMode(raw: string, font?: string): SubtitleWritingMode | undefined {
    const override = raw.match(/\\fn([^\\}]+)/i)?.[1]?.trim();
    return (override || font)?.startsWith("@") ? "vertical-rl" : undefined;
}

export function pictureWritingMode(width: number, height: number, text: string): SubtitleWritingMode {
    const lines = text.split("\n").filter(line => line.trim());
    return height > width * 1.25 && lines.some(line => line.trim().length > lines.length)
        ? "vertical-rl" : "horizontal-tb";
}

export function pictureLayout(
    box: { x: number; y: number; width: number; height: number },
    frame: { width: number; height: number }, text: string
): SubtitleLayout {
    const writingMode = pictureWritingMode(box.width, box.height, text);
    // Anchor at the centre so removing a speaker name does not move the dialogue.
    return {
        positionX: box.x + box.width / 2,
        positionY: box.y + box.height / 2,
        playResX: frame.width,
        playResY: frame.height,
        alignment: 5,
        writingMode
    };
}

// The video uses object-fit: contain. Its element also includes the letterbox bars.
export function bindSubtitleViewport(video: HTMLVideoElement, overlay: HTMLElement) {
    const resize = () => {
        if (!video.videoWidth || !video.videoHeight) return;
        const scale = Math.min(video.clientWidth / video.videoWidth, video.clientHeight / video.videoHeight);
        const width = video.videoWidth * scale;
        const height = video.videoHeight * scale;
        overlay.style.left = (video.clientWidth - width) / 2 + "px";
        overlay.style.top = (video.clientHeight - height) / 2 + "px";
        overlay.style.width = width + "px";
        overlay.style.height = height + "px";
    };
    new ResizeObserver(resize).observe(video);
    video.addEventListener("resize", resize);
    video.addEventListener("loadedmetadata", resize);
    resize();
}
