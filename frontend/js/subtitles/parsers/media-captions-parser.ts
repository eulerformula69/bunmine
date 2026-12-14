import { assWritingMode } from "../layout.js";
import { SubtitleParseError,SubtitleParseInput,SubtitleParseResult,SubtitleParser } from "../parser-types.js";

import { SubtitleFormat, type SubtitleLayout } from "../model.js";

import { MediaCaptionsAssCueMetadata,extractMediaCaptionsAssMetadata,extractMediaCaptionsAssText,matchMediaCaptionsAssMetadata,normalizeMediaCaptionsAssSource } from "./media-captions-ass-metadata.js";

import { SubtitleCueDraft,normalizeSubtitleCues } from "../normalization.js";

export interface MediaCaptionsLibraryCue {
    id: string;
    startTime: number;
    endTime: number;
    text: string;
    vertical: string;
    snapToLines: boolean;
    line: number | "auto";
    lineAlign: string;
    position: number | "auto";
    positionAlign: string;
    size: number;
    align: string;
    region: { id?: string } | null;
    style?: Record<string, string>;
}

export interface MediaCaptionsLibraryError {
    code: number;
    message: string;
    line: number;
}

export interface MediaCaptionsLibraryResult {
    metadata: Readonly<Record<string, unknown>>;
    cues: MediaCaptionsLibraryCue[];
    errors: MediaCaptionsLibraryError[];
}

export interface MediaCaptionsBrowserApi {
    parseText(source: string, options: {
        type: "srt" | "vtt" | "ass" | "ssa";
        strict: boolean;
        errors: boolean;
    }): Promise<MediaCaptionsLibraryResult>;
}

export declare const MediaCaptions: MediaCaptionsBrowserApi;

export class MediaCaptionsSubtitleParser implements SubtitleParser {
    readonly id = "media-captions";

    supports(format: SubtitleFormat): boolean {
        return format === "srt" || format === "vtt" || format === "ass" || format === "ssa";
    }

    async parse(input: SubtitleParseInput): Promise<SubtitleParseResult> {
        if (!this.supports(input.format)) {
            throw new SubtitleParseError("unsupported-format", `Unsupported subtitle format: ${input.format}`, {
                format: input.format
            });
        }

        const format = input.format as "srt" | "vtt" | "ass" | "ssa";
        const parserSource = format === "ass" || format === "ssa"
            ? normalizeMediaCaptionsAssSource(input.source)
            : input.source;
        const result = await MediaCaptions.parseText(parserSource, {
            type: format,
            strict: false,
            errors: true
        });
        const warnings = result.errors.map((error) => ({
            code: `media-captions-${error.code}`,
            message: `${error.message} (line ${error.line})`
        }));

        if (!result.cues.length && input.source.trim()) {
            throw new SubtitleParseError(
                result.errors.length ? "external-format-incompatible" : "external-empty-result",
                "media-captions could not produce subtitle cues",
                { format, cause: result.errors }
            );
        }

        const assMetadata = format === "ass" || format === "ssa"
            ? extractMediaCaptionsAssMetadata(input.source, format)
            : [];
        const usedAssMetadata = new Set<number>();
        const drafts = result.cues
            .map((cue) => {
                const assCue = matchMediaCaptionsAssMetadata(
                    assMetadata,
                    cue.startTime,
                    cue.endTime,
                    usedAssMetadata
                );
                return mapMediaCaptionsCue(cue, format, assCue);
            })
            .filter((draft): draft is SubtitleCueDraft => draft !== null);
        const normalized = normalizeSubtitleCues(drafts, format);
        return { cues: normalized.cues, format, warnings: [...warnings, ...normalized.warnings] };
    }
}

function webVttLayout(cue: MediaCaptionsLibraryCue): SubtitleLayout {
    const vertical = cue.vertical === "rl" || cue.vertical === "lr";
    const start = cue.align === "start" || cue.align === "left";
    const end = cue.align === "end" || cue.align === "right";
    const layout: SubtitleLayout = {
        writingMode: vertical ? (cue.vertical === "rl" ? "vertical-rl" : "vertical-lr") : undefined,
        alignment: start ? 1 : end ? 3 : 2
    };
    // A snapped line is a row number, never a percentage.
    const line = !cue.snapToLines && typeof cue.line === "number" ? cue.line : undefined;
    if (line === undefined && typeof cue.position !== "number") return layout;
    const pos = typeof cue.position === "number" ? cue.position : start ? 0 : end ? 100 : 50;
    const inline = cue.positionAlign === "line-left" ? 0 : cue.positionAlign === "line-right" ? 2
        : cue.positionAlign === "center" ? 1 : start ? 0 : end ? 2 : 1;
    const block = line === undefined || cue.lineAlign === "end" ? 2 : cue.lineAlign === "center" ? 1 : 0;
    const rl = cue.vertical === "rl";
    layout.alignment = vertical ? 1 + (rl ? 2 - block : block) + 3 * (2 - inline) : 1 + inline + 3 * (2 - block);
    layout.positionX = vertical ? (rl ? 100 - (line ?? 96) : line ?? 96) : pos;
    layout.positionY = vertical ? pos : line ?? 96;
    layout.playResX = layout.playResY = 100;
    return layout;
}

export function mapMediaCaptionsCue(
    cue: MediaCaptionsLibraryCue,
    format: SubtitleFormat,
    assCue?: MediaCaptionsAssCueMetadata
): SubtitleCueDraft | null {
    const assText = assCue ? extractMediaCaptionsAssText(assCue.rawText) : undefined;
    if (assText?.hasDrawingMode && !assText.text) return null;
    const sourceText = assText
        ? assText.text
        : format === "ass" || format === "ssa"
            ? cleanMediaCaptionsAssFallbackText(cue.text)
            : cue.text;

    const providerMetadata: Record<string, unknown> = {
        provider: "media-captions",
        settings: {
            vertical: cue.vertical,
            snapToLines: cue.snapToLines,
            line: cue.line,
            lineAlign: cue.lineAlign,
            position: cue.position,
            positionAlign: cue.positionAlign,
            size: cue.size,
            align: cue.align,
            regionId: cue.region?.id
        }
    };
    if (cue.style) providerMetadata.style = { ...cue.style };

    return {
        id: cue.id || undefined,
        startTime: cue.startTime,
        endTime: cue.endTime,
        text: cleanMediaCaptionsText(sourceText),
        rawText: assCue?.rawText ?? cue.text,
        format,
        layer: assCue?.layer,
        style: assCue?.style,
        ...(format === "vtt" ? webVttLayout(cue) : {
            writingMode: assCue && assWritingMode(assCue.rawText, assCue.fontName),
            alignment: assCue?.alignment,
            positionX: assCue?.positionX,
            positionY: assCue?.positionY,
            playResX: assCue?.playResX,
            playResY: assCue?.playResY
        }),
        fontName: assCue?.fontName ?? readMediaCaptionsFontName(cue.style),
        fontSize: assCue?.fontSize ?? readMediaCaptionsFontSize(cue.style),
        primaryColor: assCue?.primaryColor ?? cue.style?.["--cue-color"],
        bold: assCue?.bold ?? (cue.style?.["font-weight"] === "bold" || undefined),
        italic: assCue?.italic ?? (cue.style?.["font-style"] === "italic" || undefined),
        metadata: providerMetadata
    };
}

export function cleanMediaCaptionsText(text: string): string {
    return text
        .replace(/<br\s*\/?>/gi, "\n")
        .replace(/<[^>]+>/g, "")
        .replace(/\{\\.*?}/g, "")
        .trim();
}

export function cleanMediaCaptionsAssFallbackText(text: string): string {
    return text
        .replace(/\{[^{}\r\n]*\\[^{}\r\n]*}/g, "")
        .replace(/\\i?clip\([^)]*\)/gi, "");
}

export function readMediaCaptionsFontName(style?: Readonly<Record<string, string>>): string | undefined {
    return style?.["font-family"] || undefined;
}

export function readMediaCaptionsFontSize(style?: Readonly<Record<string, string>>): number | undefined {
    const match = style?.["font-size"]?.match(/calc\(\s*([\d.]+)\s*\//i);
    if (!match) return undefined;
    const size = Number(match[1]);
    return Number.isFinite(size) ? size : undefined;
}
