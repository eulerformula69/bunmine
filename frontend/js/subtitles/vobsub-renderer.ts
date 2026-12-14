import { decodeVobSub, type parseVobSub } from "./vobsub.js";

type Picture = ReturnType<typeof parseVobSub>["cues"][number];

export function createVobSubRenderer(canvas: HTMLCanvasElement, cues: Picture[]) {
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Canvas unavailable");
    let buffer: HTMLCanvasElement | undefined;

    const paint = (cue: Picture, first: boolean) => {
        const pixels = decodeVobSub(cue);
        const image = new ImageData(pixels, cue.width, cue.height);
        if (first) {
            context.putImageData(image, cue.x, cue.y);
            return;
        }
        // putImageData would erase earlier captions under transparent pixels.
        buffer ??= document.createElement("canvas");
        buffer.width = cue.width;
        buffer.height = cue.height;
        const surface = buffer.getContext("2d");
        if (!surface) throw new Error("Canvas unavailable");
        surface.putImageData(image, 0, 0);
        context.drawImage(buffer, cue.x, cue.y);
    };

    return (ids: number[]) => {
        context.clearRect(0, 0, canvas.width, canvas.height);
        ids.forEach((id, i) => paint(cues[id], i === 0));
        canvas.hidden = ids.length === 0;
    };
}
