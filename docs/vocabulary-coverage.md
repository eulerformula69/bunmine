# Vocabulary coverage

## Scope and data flow

The series Tools tab shows personal lexical coverage automatically.
The backend services/vocabulary_report_service.py selects available text tracks for non-ignored episodes through playback_repository.subtitle_tracks(). VobSub needs a text transcription. Bitmap-only episodes are not analyzed. Text parsing currently uses pysubs2 rather than the playback parser registry.
Sudachi analysis_units supplies morphology on a cache miss. The server streams one episode at a time into vocabulary_coverage.calculate_coverage. It uses the same candidate and match functions as the workbook. The browser renders the totals. See [Lexical analysis](lexical-analysis-guidelines.md) and [Subtitle pipeline](subtitle-pipeline.md).

## Metrics

Young, mature and Known Basic count as learned. Known Basic overrides the effective status to mature. New, learning and suspended alone do not count as learned. Kana-only lexical units are included regardless of the player's kana setting.
Repeated occurrences count separately. Speaker labels, recognized person names and non-counting grammatical units follow shared eligibility rules.
Exclude cues without Japanese text, incomplete analysis or eligible units, tracking each exclusion reason separately (`noJapaneseText`, `incompleteAnalysis`, `noEligibleUnits`) alongside the combined excluded total. Non-text and empty source cues are skipped before aggregation.
Word coverage divides learned eligible occurrences by all eligible occurrences.
Unique vocabulary divides normalized lemma (or surface fallback) keys with no unknown occurrences by all such keys. Mixed known/unknown keys are not fully covered. For nouns with reading-specific Anki statuses, the unique key includes the normalized reading. Known Basic applies to all readings.
i+N counts analyzed cues with N unknown occurrences; the final bin is i+5 or more. i+0 and i+1 use analyzed cues as denominator. Their sum means at most one unknown unit. Zero denominators display a dash.
Episode counts refer to eligible episodes and available text tracks. Aggregate counts rather than averaging episode percentages. The unknown list ranks up to 100 keys by unknown occurrence count.
Lexical coverage does not guarantee listening, grammar or story comprehension. i+1 identifies potential mining material, not guaranteed useful cards.

## Cache and refresh

The server stores per-file morphology in coverage-cache. The key combines the coverage-v2 schema, analysis and tokenizer versions, dictionary fingerprint, subtitle content digest and extension. Writes are atomic. A malformed JSON file is regenerated on the next request.

GET /library/series/{id}/vocabulary-coverage/revision computes a coverage-v5 revision from eligible episode IDs, source metadata, analyzer identity and effective vocabulary, including readings. It does not read subtitle contents. The POST job checks the revision again before publishing the result. A vocabulary change reuses the cached morphology.

The backend also persists completed coverage aggregates under `coverage-result-cache`, keyed by library database and series. A repeat POST with a matching input revision returns an already-completed job immediately, without scheduling a worker; `/library/jobs/{id}` remains compatible. The server verifies the revision against current subtitle metadata and vocabulary on every lookup, so changing the locally stored Anki vocabulary snapshot or subtitle metadata forces recomputation. Malformed or unavailable result caches fall back to the original analysis job. The existing per-file morphology cache is still reused. Initial computation is still a job; the new cache survives server restart and is shared by browsers using the same Bunmine server. Preparation Report and Mining Recommendations similarly look up their existing persistent result caches before scheduling a job. Preparation Refresh, simulation and Reposition remain available.

The completed job returns total, episodes and unique, with the episode counts and revision. The two maps use arrays of key-value pairs. The browser stores these aggregates in localStorage under bunmine.coverage.v2.{id}. It can render a saved result immediately, then check the revision without transferring the full vocabulary or subtitle corpus. Manual refresh bypasses the browser's saved totals, but can reuse a matching server-side aggregate. A series change aborts the browser request.

The difficulty view shows whether a saved result is being checked or could not be verified. The
Anki snapshot timestamp describes the vocabulary input, not the age of the subtitle analysis.
Per-episode source notes identify an alternate text track when the analyzed track differs from
the one used for playback. No text track and text with no analyzable lines are not treated as
zero coverage. Older cached results without source metadata do not imply a known track.

## Lexical difficulty

Choose the first row satisfying both thresholds in descending order, using unrounded ratios. No eligible data means no rating.

| Comfort | Word coverage | i+0 |
| --- | ---: | ---: |
| Very easy | 98% | 90% |
| Comfortable | 95% | 80% |
| Moderate | 90% | 70% |
| Requires attention | 80% | 50% |
| Hard | 65% | 25% |
| Very hard | Otherwise | Otherwise |

The same thresholds apply to the series and to individual episodes. These are Bunmine lexical heuristics, not validated proficiency thresholds or an estimate of listening comprehension. Each level has distinct localized advice. The six-segment scale fills from one to six segments; all filled segments use the rating color and empty segments remain neutral.
Mining potential is independent: high at i+1 >= 20%, moderate at >= 10% and below 20%, low below 10%. No mining advice is shown without analyzed cues. Advice is local and deterministic.
The recommendation panel requests Jiten statistics for anime. It first checks exact titles and aliases. If the library title omits a release year that Jiten lists in parentheses or brackets, a single match is enough. A short English title can match the part before the subtitle if it clearly identifies the original series. If the search fails for a title that ends in a first-season label such as `S01`, the backend retries with the base title. The backend caches results in memory for 24 hours. Jiten statistics do not affect Bunmine's calculations.
The Tools panel shows four primary metrics, a stacked i+0/i+1/i+2/i+3+ distribution, recommendations, episode lines for word coverage and i+0, compact counts and expandable details. The episode difficulty table opens directly below the series score. It marks the same starting or resuming episode as the series Play action. Episodes without analyzed lines have no rating, keep their original numbers, and leave gaps in the chart. See [UI guidelines](ui-guidelines.md).

## Limits and checks

Remaining work: unify text parsing with playback, add comparable historical snapshots and extend simulation comparisons. Keep cache version changes explicit when morphology or matching rules change. Active-job deduplication remains request-scoped; cached aggregate results use server-local JSON rather than a unified result store. For simulations, the server retains up to three baseline revisions and recalculates only cues whose possible lexical forms intersect the changed spellings or readings. The baseline includes forms that had no match. A new source revision rebuilds the baseline. General cache cleanup and browser latency measurement remain open.
Regression checks should cover text and bitmap-only episodes, ignored and missing episodes, kana, names, incomplete analysis, repeated words, mixed-status lemma keys, zero denominators, all rating boundaries and all three locales.
Check cached reopen and restart, unchanged revision without a POST job, Anki-only changes without retokenization, changed subtitle files, manual refresh, unavailable storage, failed refresh and switching series during a job. Verify npm run build:ts and npm run check; test actual browser layout and a real series separately. These are required checks, not a claim that the suite already covers them.


### Shared vocabulary inputs and refresh

Coverage, Recommendations, Preparation and both Simulation modes load `VocabularyContext`.
They share subtitle parsing, the reading-aware vocabulary index, ignored names and baseline coverage totals.
Recommendations also track frequency data and mining candidates. Preparation tracks the episode range,
note and card IDs, decks, readings and field configuration. Refresh timestamps do not invalidate analysis.
Adding a Known Basic entry only updates local results.

The Anki button syncs the configured decks for all tools. Manual requests with the same options share
one running sync. Every full collection sync checks all current notes and sibling cards. This detects
deleted notes, suspensions and mature downgrades. The player can also fetch a newly added note by ID.
Queue preview and apply still check the live Anki state.

The existing `bunmine_reposition` package adds `bunmineVocabularySnapshot` to AnkiConnect.
Run `tools/install-anki-reposition.ps1` and restart Anki after an upgrade. The action reads note fields
and card scheduling data in batches without rendering templates. The backend preserves all fields for
workbook export. Without the action, the backend uses notesInfo, findCards and getDecks.
It uses cardsInfo for ambiguous queues or incomplete search mappings. An incomplete snapshot fails
before publication. Retry after the collection settles.

### Vocabulary storage

The player, reports and analysis tools use a single database, `anki_highlight/known-anki-words.sqlite3`.
The first open imports the previous JSON file in a transaction. It checks all records and preserves
the existing card index if its generation matches. After commit, Bunmine verifies a compressed backup
in the data directory under `backups/` before removing the old file. A retry finishes interrupted
archiving without importing the same records again. Stop earlier server versions before upgrading.

The player requests `/known-anki-words?view=player` for statuses and readings. The default HTTP
response still includes full records for existing clients. Workbook export uses the same text tracks
as Coverage and reads the stored note fields. A single-note refresh updates only the affected rows.
Settings and Known Basic remain separate from the Anki vocabulary.

### Preparation performance

Open `/library/vocabulary-preparation/performance` after a successful refresh in Preparation.
The latest report is in `preparation-performance.json`. With `cardMode=addon-snapshot`,
`snapshotSeconds` measures the combined fetch, and the separate note and card times are null.
The fallback reports both times. Change counts compare normalized vocabulary statuses and readings.
A full rebuild forces analysis. A normal refresh can reuse a matching report.

## Coverage history

Expand the history below the totals to see the newest observations first. Each row shows local time, learned occurrences and their share, the share of i+0 cues and the episode count. The summary compares the latest two observations in percentage points only when their source revisions match. A source change can alter the denominator, so it gets a label instead of a progress estimate.

SQLite migration 8 stores observations in the library database. A completed report, including a cache hit, records a nonempty result only when its revision differs from the last recorded revision for that series. Returning to an earlier revision after another change records a new point. Empty reports do not erase history. If SQLite is unavailable, the report still shows totals with a warning. Library backups include history. Deleting a series deletes its observations.
