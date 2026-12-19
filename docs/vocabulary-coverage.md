# Vocabulary coverage

## Scope and data flow

The series Tools tab shows personal lexical coverage automatically, separately from the Excel report and its worksheet filters.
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

GET /library/series/{id}/vocabulary-coverage/revision computes a coverage-v4 revision from eligible episode IDs, source metadata, analyzer identity and effective vocabulary, including readings. It does not read subtitle contents. The POST job checks the revision again before publishing the result. A vocabulary change reuses the cached morphology.

The completed job returns total, episodes and unique, with the episode counts and revision. The two maps use arrays of key-value pairs. The browser stores these aggregates in localStorage under bunmine.coverage.v2.{id}. It can render a saved result immediately, then check the revision without transferring the full vocabulary or subtitle corpus. Manual refresh bypasses saved totals. A series change aborts the browser request.

## Viewing recommendations

Choose the first row satisfying both thresholds in descending order, using unrounded ratios. No eligible data means no rating.

| Comfort | Word coverage | i+0 |
| --- | ---: | ---: |
| Very easy | 98% | 90% |
| Comfortable | 95% | 80% |
| Moderate | 90% | 70% |
| Requires attention | 80% | 50% |
| Hard | 65% | 25% |
| Very hard | Otherwise | Otherwise |

These are Bunmine heuristics, not validated proficiency thresholds. Each level has distinct localized advice. The six-segment scale fills from one to six segments; all filled segments use the rating color and empty segments remain neutral.
Mining potential is independent: high at i+1 >= 20%, moderate at >= 10% and below 20%, low below 10%. No mining advice is shown without analyzed cues. Advice is local and deterministic.
The recommendation panel requests Jiten statistics for anime. It first checks exact titles and aliases. If the library title omits a release year that Jiten lists in parentheses or brackets, a single match is enough. A short English title can match the part before the subtitle if it clearly identifies the original series. If the search fails for a title that ends in a first-season label such as `S01`, the backend retries with the base title. The backend caches results in memory for 24 hours. Jiten statistics do not affect Bunmine's calculations.
The Tools panel shows four primary metrics, a stacked i+0/i+1/i+2/i+3+ distribution, recommendations, episode lines for word coverage and i+0, compact counts and expandable details. See [UI guidelines](ui-guidelines.md).

## Limits and checks

Remaining work: unify text parsing with playback, add comparable historical snapshots and a vocabulary learning simulator. Keep cache version changes explicit when morphology or matching rules change. Server-wide job deduplication, stronger cache validation and shared persistent aggregate storage are not established by the current implementation.
Regression checks should cover text and bitmap-only episodes, ignored and missing episodes, kana, names, incomplete analysis, repeated words, mixed-status lemma keys, zero denominators, all rating boundaries and all three locales.
Check cached reopen and restart, unchanged revision without a POST job, Anki-only changes without retokenization, changed subtitle files, manual refresh, unavailable storage, failed refresh and switching series during a job. Verify npm run build:ts and npm run check; test actual browser layout and a real series separately. These are required checks, not a claim that the suite already covers them.
