import { SubtitleParseError,SubtitleParseInput,SubtitleParseResult,SubtitleParseWarning,isSubtitleProviderCompatibilityError } from "./parser-types.js";

import { detectSubtitleFormat } from "./format-detection.js";

import { subtitleParserRegistry } from "./parser-registry.js";

import { normalizeSubtitleCues } from "./normalization.js";

export async function parseSubtitleSource(input: SubtitleParseInput): Promise<SubtitleParseResult> {
    const format = detectSubtitleFormat({
        format: input.format,
        filename: input.filename,
        source: input.source
    });

    const providers = subtitleParserRegistry.resolveAll(format);
    const fallbackWarnings: SubtitleParseWarning[] = [];

    for (let index = 0; index < providers.length; index += 1) {
        const provider = providers[index];
        try {
            const result = await provider.parse({ ...input, format });
            const normalized = normalizeSubtitleCues(result.cues, result.format);
            const cues = normalized.cues;
            // ASS events may be grouped by style (dialogue, opening, ending).
            // Preserve provider indices only for restoring pre-timeline candidate snapshots.
            if (cues.some((cue, i) => i > 0 && cue.startTime < cues[i - 1].startTime)) {
                cues.forEach((cue, i) => { cue.legacyTrackIndex = i; });
                cues.sort((a, b) => a.startTime - b.startTime);
            }
            return {
                cues,
                format: result.format,
                warnings: [...fallbackWarnings, ...result.warnings, ...normalized.warnings]
            };
        } catch (cause) {
            const canFallback = cause instanceof SubtitleParseError
                && isSubtitleProviderCompatibilityError(cause)
                && index < providers.length - 1;
            if (canFallback) {
                fallbackWarnings.push({
                    code: "provider-fallback",
                    message: `${provider.id} could not parse ${format}; using ${providers[index + 1].id}`
                });
                continue;
            }
            if (cause instanceof SubtitleParseError) throw cause;
            throw new SubtitleParseError("provider-failed", `Subtitle provider ${provider.id} failed`, {
                format,
                cause
            });
        }
    }

    throw new SubtitleParseError("unsupported-format", `Unsupported subtitle format: ${format}`, { format });
}
