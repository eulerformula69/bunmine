import { readMachineSettings, writeMachineSettings } from "./machine-settings.js";

export const defaults = {
    keyPlay: "Space",
    keyPrevious: "ArrowLeft",
    keyNext: "ArrowRight",
    keyBackward: "Shift+ArrowLeft",
    keyForward: "Shift+ArrowRight",
    keyPreviousFrame: "Comma",
    keyNextFrame: "Period",
    keyAsk: "KeyW",
    keyReplay: "KeyR",
    keySearch: "Slash",
    keySubtitles: "KeyS",
    fullscreen: "KeyF",
    saveCandidate: "Alt+KeyQ",
};
export type Command = keyof typeof defaults;
export const commands = Object.keys(defaults) as Command[];
const valid = /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Meta\+)?(Key[A-Z]|Digit[0-9]|Space|Arrow(Left|Right|Up|Down)|Comma|Period|Slash|Semicolon|Quote|Backquote|BracketLeft|BracketRight|Backslash|Equal|Minus|Home|End|PageUp|PageDown|Numpad[0-9])$/;

export function combination(event: KeyboardEvent): string {
    return [
        event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift",
        event.metaKey && "Meta", event.code,
    ].filter(Boolean).join("+");
}

export function displayShortcut(code: string): string {
    const symbols: Record<string, string> = {
        Comma: ",", Period: ".", Slash: "/", ArrowLeft: "←", ArrowRight: "→",
        ArrowUp: "↑", ArrowDown: "↓", Semicolon: ";", Minus: "-", Equal: "=",
        BracketLeft: "[", BracketRight: "]", Backquote: "`", Quote: "'", Backslash: "\\",
    };
    return code.split("+").map(part => symbols[part] ?? part.replace(/^(Key|Digit)/, "")).join("+");
}

export function shortcuts(): Record<Command, string> {
    const settings = readMachineSettings();
    const result = {...defaults};
    for (const command of commands) {
        const value = settings["shortcut." + command];
        if (typeof value === "string" && valid.test(value)) result[command] = value;
    }
    const used = new Set(commands.filter(key => key !== "keyAsk").map(key => result[key]));
    if (used.has(result.keyAsk)) {
        const alternatives = ["KeyW", "Shift+KeyW", "Alt+KeyW", ...Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZ", c => "Key" + c)];
        result.keyAsk = alternatives.find(code => !used.has(code))!;
    }
    return result;
}

export function shortcutCommand(event: KeyboardEvent): Command | undefined {
    if (event.isComposing) return;
    const code = combination(event);
    const assigned = shortcuts();
    return commands.find(command => assigned[command] === code);
}

export function assignShortcut(command: Command, code: string) {
    if (!valid.test(code)) return "invalid";
    const assigned = shortcuts();
    const conflict = commands.find(other => other !== command && assigned[other] === code);
    if (conflict) return conflict;
    writeMachineSettings({["shortcut." + command]: code});
}

export function resetShortcuts() {
    writeMachineSettings(Object.fromEntries(commands.map(command => ["shortcut." + command, defaults[command]])));
}
