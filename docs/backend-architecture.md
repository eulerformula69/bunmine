# Backend architecture

## Application and settings

`create_app(settings, initialize=True)` creates the Flask application. Imports do not start the server or contact Anki.
`Settings` holds all configuration. Routes use `current_settings()`. Background work receives settings as an argument.
Logging setup keeps existing root handlers.

Startup copies missing legacy data before it creates directories. Existing destination files stay unchanged.
Cover path migration changes only legacy paths. Repeated startup keeps current paths unchanged.
Startup then prepares the database and starts the stale Anki check.

## Routes and services

Routes check input and call services. Services contain application rules. Repositories contain database queries.
The layer split is a target, with existing exceptions. Some routes call repositories directly, and the root library modules still contain SQL.
Changes to those modules can move queries into repositories without a separate architecture rewrite.
`video_service.resolve_media_file()` checks a library file ID, its resolved path, its library root, and its disk state.
Video export, candidate export, and playback routes share this check.

Media routes reject path separators, unsupported extensions, and paths outside the configured root.
Series relink checks the selected path against the media library root before a recursive scan.
`POST /library/scan` starts a scan. `GET /library/scan` returns 405.
Candidate list and candidate creation use separate GET and POST handlers.

Anki synchronization uses `services/anki_word_sync_service.py`. Pure word rules use `services/anki_word_model.py`. Storage and matching share reading extraction and status priority in `backend/anki_fields.py`. The vocabulary SQLite queries live in `repositories/anki_analysis_store.py`. The migration service archives the legacy file after the transaction commits. Library relinking and cover migration use `repositories/file_paths.py` within their original transactions.
Known Basic and Anki highlight settings use JSON schema version 1. The Anki vocabulary snapshot uses SQLite. Readers accept legacy files without a version and add the version on the next write.
Writes use a temporary file in the same directory, flush its contents, and replace the destination atomically.
Invalid JSON and unsupported versions cause an error. Writes keep those files unchanged for manual recovery.
A shared reentrant lock covers complete Anki updates in the single-process desktop server, including network requests.
Concurrent updates wait for the current operation. This lock does not coordinate separate server processes or external file editors.
Refresh timestamps change only after the word data write succeeds. The word file and settings file are separate atomic writes.

Text cleanup uses `text_processing.strip_html()`. Its documented options preserve each caller's existing output.

## HTTP downloads

`http_client.py` supplies bounded reads and JSON requests. Anki keeps a small adapter for its action protocol and response checks.
Cover downloads validate each redirect and pin the checked public IP address for the connection.
TLS still checks the original host name. Proxy settings cannot bypass the pinned connection.
Subtitle downloads accept approved HTTPS hosts and subtitle extensions. They enforce the five MiB limit during the read.
Both download paths reject file URLs before network access.

## SQLite

`connection.py` sets the connection timeout and busy timeout to five seconds.
`get_db(..., immediate=True)` owns the write transaction for candidate claims and updates.
A concurrent writer waits for that transaction. Exceptions roll back changes.
The migration runner enables WAL for both new and existing databases during initialization.
It locks schema changes and commits migrations with their version update.
Migration numbers remain unchanged for existing databases, including the gap at version 2.
Version 3 creates candidate tables. Version 4 adds the revision column. Version 8 adds coverage history with cascading deletion when a series is removed. Version 9 adds temporary media export leases per candidate. Backups exclude both acquisition and export leases.

`episode_file_query.py` supplies the shared primary-file query.
`playback_repository.get_library_file_by_id()` reads a file without changing its existence flag.
Scans and `POST /library/refresh-files` update disk existence. Refresh batches contain up to 500 IDs.

## Responses and jobs

API errors use `{ok: false, error: {code, message}}`. The response helper can add a request ID and error details.
Unexpected errors use a neutral message and a logged request ID. Input errors return 400. Upstream errors return 502.
The response normalizer accepts older service payloads and returns the same error shape.

The job service limits stored jobs by age and count. Active jobs remain available. A shared ThreadPoolExecutor runs at most four workers; additional jobs wait. Coverage, recommendation analysis and preparation reports deduplicate matching active requests by operation, database, series, options and input revision. Mutating operations and exports are not deduplicated. Deduplication is process-local. A metadata revision cannot detect every change to file contents.
The start response for a running coverage, recommendation, preparation report or simulation request includes a private subscription token. Shared requests get distinct tokens for the same job. Status responses omit tokens. On abort, timeout, page exit or polling failure, the browser sends `DELETE /library/jobs/{id}/subscriptions/{token}`. Duplicate releases return 204. A lost connection can prevent delivery.

After the final release, the job enters `cancelling`. Queued work skips the worker. Running analyses stop at the next file or cue check and finish as `cancelled`. A new request can start immediately. Normal server shutdown signals these analyses too. Cancellation does not roll back completed writes or interrupt Anki refresh, Reposition or other mutations.

## Derived data caches

Separate expensive source analysis from user-dependent aggregates. Persist morphology across restarts and key it by content, format and analysis version. Anki changes must not invalidate morphology; a changed episode must not invalidate unrelated morphology.
Validate revisions cheaply before starting jobs. Metadata checks are not content verification. Include source selection, episode membership and algorithm versions in revision keys. Check for source changes during analysis before publishing results.
Render saved aggregates before validation and skip jobs when revisions match. Use atomic disk writes. Manual refresh may bypass aggregates while retaining morphology. Prevent duplicate work and stale responses; browser cancellation alone does not provide server-wide deduplication.

Coverage stores morphology and aggregates in separate server caches. The browser requests a revision and receives aggregate totals when needed. See [Vocabulary coverage](vocabulary-coverage.md).

Full Anki refreshes upsert changed records and delete missing rows in a single transaction. The compact player view omits full note fields. A failed refresh rolls back the transaction. [Backup and recovery](backup.md) lists the data to keep.

AniList searches share a process-wide request interval of two seconds. Temporary network errors, HTTP 429 and selected 5xx responses permit up to two retries. A long Retry-After starts a cooldown so the search can fall back to Kitsu. Other HTTP clients keep their own retry policies. FFmpeg routes expose only safe diagnostic messages and retain the request ID for log lookup.


## Shared subtitle analysis and feature boundaries

`repositories/subtitle_analysis_repository.py` selects eligible text subtitle sources for coverage and recommendations. Candidate and episode queries belong to their respective repositories. Series name management belongs to library routes, not recommendation routes.

`services/subtitle_analysis.py` owns shared subtitle parsing, morphology cache, vocabulary inputs, coverage source selection and coverage input revisions. Coverage, preparation and recommendations consume this infrastructure rather than importing implementation details from another feature service. Feature-specific ranking, simulation and report formatting remain in their own services. Preserve existing compatibility aliases until callers and tests can be migrated deliberately.

Coverage and preparation use the same series-name exclusions, including simulation and revision invalidation. Player and Tools use the same recommendation engine. Candidate database read failures abort recommendation analysis and are logged; never publish an aggregate computed with silently missing exclusions.

The morphology cache hashes and parses the same in-memory subtitle bytes. A file replacement during parsing takes effect on the next read.

## Frontend architecture

Keep the existing TypeScript modules and Flask API; no framework migration is required. Controllers coordinate state, lifecycle, user events and asynchronous operations. Pure transformations belong in model modules, DOM rendering in view modules, network job handling in API modules, and persistence in storage modules when the feature warrants that separation.

Vocabulary preparation is the reference example: `frontend/js/library/vocabulary-preparation-{controller,model,view,api,storage}.ts`. Preserve the existing storage keys and API contracts unless a deliberate migration is planned. Keep Reposition preview, confirmation and server-side revalidation intact. Do not duplicate business rules between Player and Tools or move authoritative lexical decisions into the browser.

Library Recommendations and Preparation share `library/known-basic-selection.ts` for selected vocabulary. It reuses the Player known-basic action and backend Japanese analysis. After a successful save or undo, the `library-known-basic-added` event triggers report refreshes and invalidates the preparation preview. Both backend report revisions already include known-basic vocabulary; morphology caches remain reusable.

## Data ownership and change checklist

SQLite owns library and candidate records; Anki owns card state, with local word snapshots for analysis. Series names and saved learning plans are user data, not disposable caches. Plans currently live in browser localStorage. Jobs are transient process-local state. Derived JSON caches and browser report snapshots are rebuildable, not authoritative.

For a new feature, identify the owning layer, reuse shared analysis and job infrastructure, specify persistence and invalidation, handle failures explicitly, preserve existing API contracts, and run `npm run check`. Add regression coverage for changed behavior; do not weaken existing assertions to accommodate a refactor. Verify browser and real Anki workflows separately where relevant.

## Refactoring checkpoint (2026-12-21)

The architecture refactoring through commit `2bc82bb` is complete for the identified immediate changes; the user confirmed the full check suite passed. This is not a claim that every legacy path or concurrency edge case has been audited. Remaining investigations and deferred work are tracked in [NEXT.md](../NEXT.md#architecture-follow-up).
