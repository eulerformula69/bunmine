// DVD subpictures can span several 2048-byte MPEG program stream sectors.
function packetAt(data: Uint8Array, offset: number, stream: number) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    let packet: Uint8Array | undefined;
    let written = 0;
    for (let sector = offset; sector < data.length; sector += 2048) {
        if (view.getUint32(sector) !== 0x1ba) break;
        const pes = sector + 14 + (data[sector + 13] & 7);
        if (view.getUint32(pes) !== 0x1bd) break;
        const id = pes + 9 + data[pes + 8];
        const end = pes + 6 + view.getUint16(pes + 4);
        if (end > sector + 2048 || end > data.length || id >= end) break;
        if (data[id] !== 0x20 + stream) continue;
        if (!packet) packet = new Uint8Array(view.getUint16(id + 1));
        packet.set(data.subarray(id + 1, end), written);
        written += end - id - 1;
        if (written === packet.length) return new DataView(packet.buffer);
    }
    throw new Error("Incomplete VobSub packet");
}

function readCue(packet: DataView, time: number, palette: number[]) {
    let pos = packet.getUint16(2);
    let start = time, end = Infinity;
    let colors = 0, alpha = 0, x = 0, y = 0, width = 0, height = 0;
    const fields = [0, 0];
    while (true) {
        const date = time + packet.getUint16(pos) * 1024 / 90000;
        const next = packet.getUint16(pos + 2);
        let cursor = pos + 4;
        while (true) {
            const command = packet.getUint8(cursor++);
            if (command === 255) break;
            switch (command) {
                case 0:
                case 1:
                    start = date;
                    break;
                case 2:
                    end = date;
                    break;
                case 3:
                    colors = packet.getUint16(cursor);
                    cursor += 2;
                    break;
                case 4:
                    alpha = packet.getUint16(cursor);
                    cursor += 2;
                    break;
                case 5:
                    x = packet.getUint16(cursor) >> 4;
                    width = (packet.getUint16(cursor + 1) & 4095) - x + 1;
                    y = packet.getUint16(cursor + 3) >> 4;
                    height = (packet.getUint16(cursor + 4) & 4095) - y + 1;
                    cursor += 6;
                    break;
                case 6:
                    fields[0] = packet.getUint16(cursor);
                    fields[1] = packet.getUint16(cursor + 2);
                    cursor += 4;
                    break;
                default:
                    throw new Error("Unsupported VobSub command");
            }
        }
        if (next === pos) break;
        if (next < cursor) throw new Error("Invalid VobSub control offset");
        pos = next;
    }
    const rgba = [0, 4, 8, 12].map(shift => {
        const rgb = palette[(colors >> shift) & 15];
        return [rgb >> 16, (rgb >> 8) & 255, rgb & 255, ((alpha >> shift) & 15) * 17];
    });
    return {start, end, x, y, width, height, fields, rgba, packet};
}

export function parseVobSub(index: string, data: Uint8Array) {
    const size = index.match(/^size:\s*(\d+)x(\d+)/im);
    const width = Number(size?.[1]), height = Number(size?.[2]);
    const palette = index.match(/^palette:(.*)/im)?.[1].split(",").map(value => parseInt(value, 16));
    if (!width || !height || width > 4096 || height > 4096 || palette?.length !== 16) {
        throw new Error("Invalid VobSub dimensions or palette");
    }
    const cues = [];
    let stream = -1;
    for (const line of index.split(/\r?\n/)) {
        const language = line.match(/^id:\s*(\w+),\s*index:\s*(\d+)/i);
        if (language) stream = /^(ja|jpn|jap)$/i.test(language[1]) ? Number(language[2]) : -1;
        if (stream < 0) continue;
        const entry = line.match(/^timestamp:\s*(\d+):(\d+):(\d+):(\d+),\s*filepos:\s*([a-f\d]+)/i);
        if (!entry) continue;
        const time = +entry[1] * 3600 + +entry[2] * 60 + +entry[3] + +entry[4] / 1000;
        const cue = readCue(packetAt(data, parseInt(entry[5], 16), stream), time, palette);
        if (cue.width <= 0 || cue.height <= 0 || cue.x + cue.width > width || cue.y + cue.height > height) {
            throw new Error("Invalid VobSub rectangle");
        }
        cues.push(cue);
    }
    if (!cues.length) throw new Error("No Japanese VobSub cues");
    return {width, height, cues};
}

// Each field stores alternate rows as variable-length runs of 4-bit values.
export function decodeVobSub(cue: ReturnType<typeof readCue>) {
    const pixels = new Uint8ClampedArray(cue.width * cue.height * 4);
    const packed = new Uint32Array(pixels.buffer);
    const colors = new Uint32Array(new Uint8Array(cue.rgba.flat()).buffer);
    for (let field = 0; field < 2; field++) {
        let offset = cue.fields[field] * 2;
        function nibble() {
            const byte = cue.packet.getUint8(offset >> 1);
            return offset++ % 2 ? byte & 15 : byte >> 4;
        }
        for (let row = field; row < cue.height; row += 2) {
            let column = 0;
            while (column < cue.width) {
                let code = nibble();
                for (const threshold of [4, 16, 64]) {
                    if (code >= threshold) break;
                    code = code * 16 + nibble();
                }
                const count = (code >> 2) || cue.width - column;
                if (column + count > cue.width) throw new Error("Invalid VobSub run");
                const start = row * cue.width + column;
                packed.fill(colors[code & 3], start, start + count);
                column += count;
            }
            offset += offset % 2;
        }
    }
    return pixels;
}
