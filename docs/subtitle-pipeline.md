# Subtitle pipeline

Use one playback path for all subtitle formats. A new format supplies data to the player. It must not implement its own speaker filter, vocabulary lookup, comprehension threshold, selection rules or font settings.

## Data flow

1. Load and replace tracks through `loadSubtitleTracks` in [playback-tracks.ts](../frontend/js/subtitles/playback-tracks.ts). Cancel the previous load before switching episodes.
2. Parse text through the existing parser registry. Normalize timestamps in seconds and retain the original text. Keep the cue index stable for the sidebar, selection and Anki.
3. Map source geometry to [SubtitleLayout](../frontend/js/subtitles/model.ts). Keep the layer on the cue. Convert coordinates to the visible video rectangle, excluding letterbox bars. Use the same anchor when filtering changes the text width.
4. Pass active entries through [resolveSubtitleEntry](../frontend/js/subtitles/render-model.ts) and [renderSubtitleFrame](../frontend/js/subtitles/subtitles.ts). Apply visibility and comprehension rules to the display text. Use player font, size, weight, outline, color and vocabulary highlighting in player mode.
5. Keep original styling strictly opt-in. Loading a track or toggling speaker names must never change this preference. `preferVobSub` selects the source of geometry only.

## Format adapters

- ASS and SSA supply script resolution, static position, alignment and layer. A vertical font marker (`@`) supplies direction without selecting its font in player mode.
- WebVTT supplies direction, alignment and percentage coordinates. A numbered line is not a percentage. Use player defaults for missing layout data, including plain SRT.
- VobSub contains pixels. Match the Japanese transcription by time in [bitmap-playback.ts](../frontend/js/subtitles/bitmap-playback.ts). Use the picture centre as the anchor and infer vertical writing from the rectangle and line lengths. Keep the transcription timing and index for text playback. Never infer text by stripping pixels. When no text track is available, show the original bitmap. Text filters require a transcription.
- Keep decoding and pixel painting inside the bitmap adapter. Do not copy the frame clock or add a format switch to the player UI.

## Verify a change

Run `npm run typecheck`, `npm run test:subtitles`, `node tests/playback-restore-tests.mjs` and `node tests/subtitle-display-settings-tests.mjs`. In the player, check a positioned ASS sign, overlapping layers and horizontal and vertical bitmap captions. Toggle speaker names while paused. Check the anchor, font and selection after resizing the video and switching episodes. Use a copy of the library for playback tests.
