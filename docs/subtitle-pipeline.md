# Subtitle pipeline

Use one playback path for all subtitle formats. A new format supplies data to the player. It must not implement its own speaker filter, vocabulary lookup, comprehension threshold, selection rules or font settings.

## Data flow

1. Load and replace tracks through `loadSubtitleTracks` in [playback-tracks.ts](../frontend/js/subtitles/playback-tracks.ts). Cancel the previous load before switching episodes.
2. Parse text through the existing parser registry. Normalize timestamps in seconds and retain the original text. Use one start-time order for the sidebar, selection and Anki; equal starts retain provider order and overlay layers still control painting. Read older candidate snapshots in their capture order.
3. Map source geometry to [SubtitleLayout](../frontend/js/subtitles/model.ts). Keep the layer on the cue. Convert coordinates to the visible video rectangle, excluding letterbox bars. Use the same anchor when filtering changes the text width.
4. Pass active entries through [resolveSubtitleEntry](../frontend/js/subtitles/render-model.ts) and [renderSubtitleFrame](../frontend/js/subtitles/subtitles.ts). Apply visibility and comprehension rules to the display text. Use player font, size, weight, outline, color and vocabulary highlighting for all text.
5. Discard source typography. Never add a style toggle or an alternative text renderer. Decide whether a transcription exists before applying filters. A hidden caption must stay hidden, even if a bitmap exists.

## Format adapters

- ASS and SSA supply script resolution, static position, alignment and layer. A vertical font marker (`@`) supplies direction without selecting its font for all text.
- WebVTT supplies direction, alignment and percentage coordinates. A numbered line is not a percentage. Use player defaults for missing layout data, including plain SRT.
- VobSub contains pixels. Match the Japanese transcription by time in [bitmap-playback.ts](../frontend/js/subtitles/bitmap-playback.ts). Use the picture centre as the anchor and infer vertical writing from the rectangle and line lengths. Keep the transcription timing and index for text playback. Never infer text by stripping pixels. For a selected bitmap track, draw only pictures without a matching transcription. If the text track fails or is empty, draw the whole bitmap track. A selected text track takes precedence over an alternate bitmap track. Text filters require a transcription.
- Use VobSub ink bands only to locate furigana. Resolve the marked text through the shared Japanese analysis cache. Sudachi readings can differ from the original pronunciation. Render ruby with player typography. Attach the reading to its base text only while that text is visible. Keep readings out of copied text, search and Anki fields. Skip ambiguous matches.
- Keep decoding and pixel painting inside the bitmap adapter. Do not copy the frame clock or add a format switch to the player UI.

## Verify a change

Run `npm run typecheck`, `npm run test:subtitles`, `node tests/playback-restore-tests.mjs` and `node tests/subtitle-display-settings-tests.mjs`. In the player, check a positioned ASS sign, overlapping layers and horizontal and vertical bitmap captions. Toggle speaker names while paused. Check the anchor, font and selection after resizing the video and switching episodes. Use a copy of the library for playback tests.

## Analytics consumers

Reports must reuse track selection, normalization and lexical eligibility rules rather than introduce format-specific comprehension logic. VobSub pixels are not text: analyze the associated transcription, not the IDX file. Report missing text separately from unknown vocabulary.
Vocabulary coverage shares playback_repository.subtitle_tracks() with playback but currently parses text using pysubs2. Full parser parity remains a target. Do not claim OCR support or count bitmap-only episodes as analyzed. Analyze each cue once on a morphology cache miss.
See [Vocabulary coverage](vocabulary-coverage.md).
