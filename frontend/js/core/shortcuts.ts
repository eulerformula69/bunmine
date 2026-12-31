import { readMachineSettings, writeMachineSettings } from "./machine-settings.js";
import { t } from "./translate.js";

export const defaults = {
    keyPlay: "Space",
    keyVolumeUp: "WheelUp",
    keyVolumeDown: "WheelDown",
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

export type VolumeCommand = "keyVolumeUp" | "keyVolumeDown";
export function isVolumeCommand(command: Command): command is VolumeCommand {
    return command === "keyVolumeUp" || command === "keyVolumeDown";
}
const validWheel = /^(Ctrl\+)?(Alt\+)?(Shift\+)?(Meta\+)?Wheel(Up|Down)$/;
function validForCommand(command: Command, code: string): boolean {
    return valid.test(code) || (isVolumeCommand(command) && validWheel.test(code));
}
function withModifiers(event: KeyboardEvent | WheelEvent, code: string): string {
    return [
        event.ctrlKey && "Ctrl", event.altKey && "Alt", event.shiftKey && "Shift",
        event.metaKey && "Meta", code,
    ].filter(Boolean).join("+");
}
export function combination(event: KeyboardEvent): string {
    return withModifiers(event, event.code);
}
export function wheelCombination(event: WheelEvent): string | undefined {
    if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    return withModifiers(event, event.deltaY < 0 ? "WheelUp" : "WheelDown");
}

export function displayShortcut(code: string): string {
    const symbols: Record<string, string> = {
        Comma: ",", Period: ".", Slash: "/", ArrowLeft: "←", ArrowRight: "→",
        ArrowUp: "↑", ArrowDown: "↓", Semicolon: ";", Minus: "-", Equal: "=",
        WheelUp: t("shortcutWheelUp"), WheelDown: t("shortcutWheelDown"),
        BracketLeft: "[", BracketRight: "]", Backquote: "`", Quote: "'", Backslash: "\\",
    };
    return code.split("+").map(part => symbols[part] ?? part.replace(/^(Key|Digit)/, "")).join("+");
}

export function shortcuts(): Record<Command, string> {
    const settings = readMachineSettings();
    const result = {...defaults};
    for (const command of commands) {
        const value = settings["shortcut." + command];
        if (typeof value === "string" && validForCommand(command, value)) result[command] = value;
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

export function shortcutWheelCommand(event: WheelEvent): VolumeCommand | undefined {
    const code = wheelCombination(event);
    if (!code) return;
    const assigned = shortcuts();
    return commands.filter(isVolumeCommand).find(command => assigned[command] === code);
}

export function assignShortcut(command: Command, code: string) {
    if (!validForCommand(command, code)) return "invalid";
    const assigned = shortcuts();
    const conflict = commands.find(other => other !== command && assigned[other] === code);
    if (conflict) return conflict;
    writeMachineSettings({["shortcut." + command]: code});
}

export function resetShortcuts() {
    writeMachineSettings(Object.fromEntries(commands.map(command => ["shortcut." + command, defaults[command]])));
}
