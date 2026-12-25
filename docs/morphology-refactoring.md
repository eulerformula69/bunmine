# Sudachi-only refactoring – execution log and architecture contract

## Current architecture

Sudachi is the only morphology engine. The migration removed the Kuromoji npm package, dictionary assets, routes and browser fallback. Flask provides UTF-16 lexical units and candidate evidence. The player resolves the local status snapshot synchronously. Python resolves matches in the workbook and computes series coverage. Regression tests compare both implementations.

## A02 – versioned contract

The contract for a normalized analysis response must include:

- `analysisVersion`: stable identifier for tokenizer mode, POS/role rules, candidate building and normalization. Keep distinct from `dictionaryVersion`.
- `dictionaryVersion`: actual runtime Sudachi dictionary identity/version; do not assume the pinned package was loaded successfully.
- `state`: `pending | complete | incomplete | error`. Never treat pending/incomplete/error as complete or declare i+0 based on them.
- `text`, `tokens`, candidate `spans` and optional diagnostics explaining matched forms and covered unit indices. Each token keeps `surface`, `start`, `end`, `reading`, `lemma`, `normalized`, `variant`, `pos`, `role`.
- `start` inclusive and `end` exclusive in **UTF-16 code units** for browser compatibility; e.g. 😀 occupies two code units. For every token, `text.slice(start, end) === surface` in JavaScript.
- Single and batch requests must keep current `/japanese/analyze` API compatible until all clients migrate; only introduce breaking fields under an explicit version.

Lifecycle and cache rules:

1. Pending results cannot be rendered as verified vocabulary matches; complete means offsets and morphology are validated, incomplete means some Japanese spans remain unaccounted for, error records a recoverable failure.
2. Cache morphology under `(dictionaryVersion, analysisVersion, text)`; cache lexical matching separately under morphology identity and Anki/known-word revision. Add Known invalidates matching only.
3. Deduplicate requests in flight, prioritize visible subtitles, drop stale responses when subtitle/episode generation changes, and allow retry after failures.
4. Subtitle search should index original text immediately, and readings/lemmas/romaji as analysis becomes available. Do not refetch the whole episode on every keystroke.
5. Add Known must not silently save a guessed lemma if Sudachi is unavailable.

## Initial regression references

Retain `tests/fixtures/lexical-sudachi.json` unchanged as a comparison snapshot. Add targeted cases when implementing each phase: `😀叱られた` (UTF-16), `雨が降りそうだ` (降る), `足手まとい`, `買わなかった`, `バレー / バレ`, `ﾃﾚﾋﾞ / テレビ`, `食べて寝る`, `食べてしまった`, `食べさせられた`, `生物`, `気をつけた`, `東京都立`.

## Verification and implementation, 2026-12-20

- SudachiPy 0.7.0 loads the core 20261015 system.dic by absolute path. Its SHA-256 digest and package version identify the dictionary. Restart Flask when replacing it. This installation uses the bundled core dictionary only.
- POST /japanese/analyze accepts includeEvidence for ordered forms, span basis and lexical unit indices. The default retains candidates. The morphologyOnly snapshot stays unchanged. Python and TypeScript compare spans, selected highlights and learned indices on live input.
- The player uses server evidence. TypeScript remains the comparison model and supports older responses. The browser keeps Anki status local. A status revision invalidates matches independently of morphology.
- Background batches wait for visible requests between batches. Requests already sent can finish. Episode identity guards repaint. The next prefetch after five minutes checks the version on a cache hit.
- Search uses literal text immediately and caches token forms for subsequent searches. Visible and background completion refresh active searches. The active track retains its original and displayed text analyses until replacement. The shared cache holds 6,000 entries. Memory for the active track scales with distinct lines.
- Add Known keeps a multi-word selection verbatim. It requires a lemma for an isolated verb. Missing or incomplete morphology prevents writes. Ruby tests cover repeated stems, emoji and okurigana.
- The former Excel report used Python to resolve expressions. Coverage uses independent learned indices. Homographs such as 人気 and 生物 still share the spelling key when Anki lacks sense or reading information.
- Clean npm install, build, frontend suite and pytest ran locally. Chrome played a six-second clip in an isolated Flask app. Selecting 食べてしまった stored 食べる in the temporary Known Basic list.
- One local SRT contained 1,703 cues and 8,944 candidate spans. Parsing and morphology took 349 ms cold and 67 ms warm. Span construction took 114 ms and 113 ms. These measurements exclude network and rendering. There is no pre-migration timing baseline.
- Chrome tested 6,010 cues, romaji search for the first cue after background analysis, rapid seeking and alternating subtitle tracks. The temporary server shut down after playback.
- Anki imports keep independent reading statuses. Tests cover 人気 and 生物, incremental refresh, Known Basic precedence and mismatched readings. The former Excel tests were retired with the export.
- Server coverage jobs return aggregates. Repeated jobs on a local series produced identical results. A zero-width Sudachi continuation after a normalized ellipsis had caused 75 incomplete lines. Analysis v4 skips empty ranges. The same source then had zero incomplete lines.
- See [coverage](vocabulary-coverage.md) for cache invalidation and [matching](lexical-analysis-guidelines.md) for the limits of reading-based disambiguation.
