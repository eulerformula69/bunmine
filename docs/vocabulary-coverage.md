# Vocabulary coverage

## Scope and data flow

The series Tools tab shows personal lexical coverage automatically, separately from the Excel report and its worksheet filters.
The backend services/vocabulary_report_service.py selects available text tracks for non-ignored episodes through playback_repository.subtitle_tracks(). VobSub needs a text transcription. Bitmap-only episodes are not analyzed. Text parsing currently uses pysubs2 rather than the playback parser registry.
Sudachi analysis_units supplies morphology on a cache miss. The frontend library/vocabulary-report-controller.ts uses shared lexical matches, learned indices, speaker spans and countReason. See [Lexical analysis](lexical-analysis-guidelines.md) and [Subtitle pipeline](subtitle-pipeline.md).

## Metrics

Young, mature and Known Basic count as learned. Known Basic overrides the effective status to mature. New, learning and suspended alone do not count as learned. Kana-only lexical units are included regardless of the player's kana setting.
Repeated occurrences count separately. Speaker labels, recognized person names and non-counting grammatical units follow shared eligibility rules.
Exclude cues without Japanese text, incomplete analysis or eligible units, tracking each exclusion reason separately (`noJapaneseText`, `incompleteAnalysis`, `noEligibleUnits`) alongside the combined excluded total. Non-text and empty source cues are skipped before aggregation.
Word coverage divides learned eligible occurrences by all eligible occurrences.
Unique vocabulary divides normalized lemma (or surface fallback) keys with no unknown occurrences by all such keys. Mixed known/unknown keys are not fully covered.
i+N counts analyzed cues with N unknown occurrences; the final bin is i+5 or more. i+0 and i+1 use analyzed cues as denominator. Their sum means at most one unknown unit. Zero denominators display a dash.
Episode counts refer to eligible episodes and available text tracks. Aggregate counts rather than averaging episode percentages. The unknown list ranks up to 100 keys by unknown occurrence count.
Lexical coverage does not guarantee listening, grammar or story comprehension. i+1 identifies potential mining material, not guaranteed useful cards.

## Cache and refresh

The morphology cache under the configured data directory in coverage-cache uses JSON filenames keyed by SHA-256 of the coverage-v1 version, file content digest and extension. Writes use the shared atomic JSON writer. Cached cue metadata is reassigned to the current episode.
GET /library/series/{id}/vocabulary-coverage/revision hashes coverage-v2, eligible episode IDs and ordered source metadata (episode ID/title, path, size, mtime and ctime). It does not read subtitle contents. Metadata checks are not content verification.
The POST coverage job reads files, reuses morphology by content hash, returns cues and revision, and checks the source revision again before returning.
The browser stores aggregates, episode and unique-key maps, episode counts and revision in localStorage under bunmine.coverage.v1.{id}. The revision combines the source revision and a fingerprint of sorted normalized effective word statuses (SHA-256 when available, otherwise the serialized signature).
Render saved aggregates before fetching word snapshots and source revision. Skip the job when revisions match. Manual refresh bypasses aggregates but retains morphology reuse. Preserve displayed results on failure. Suppress concurrent loads for the same view and abort the browser request when switching series.
Browser storage is origin/profile-specific and can be unavailable. It is not a shared server-side report database. Validation still fetches the full word snapshot; a changed revision transfers all cues.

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
