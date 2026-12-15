# UI guidelines

## Placement and hierarchy

Keep persistent analytics in the relevant page or tab. Use dialogs for focused actions, not for information that should remain visible during normal navigation.
Show the main metrics first. Keep supporting counts compact and place long tables and lists in expandable sections.
Use balanced responsive grids, meaningful labels, and existing theme tokens. Avoid orphan metric cards and unnecessary horizontal space.
Use a stacked bar for mutually exclusive categories and a line chart for comparisons across ordered episodes. Include labels, legends and numeric values. Missing data must not appear as zero.

## Loading and refresh

Render the last valid cached result before awaiting network requests. Validate its revision in the background.
Show a blocking loading state only when no usable result exists. Preserve the previous result on refresh failure and indicate that it may be stale.
Provide manual refresh. Prevent duplicate requests for the same view and ignore responses for a previous selection. Browser cancellation does not cancel accepted server work.
Cache checks must be cheaper than regeneration. See [Backend architecture](backend-architecture.md).

## Semantic colors

Keep a status label and its indicator semantically consistent. For a segmented rating scale, use the current rating's color for every filled segment and a neutral color for unfilled segments. Do not mix warning and success colors in a single rating merely to show the range of possible ratings.
A distribution chart may use distinct colors for distinct categories; that is not a single rating scale.
Use text and numeric values as well as color. Keep Anki status colors separate from analytical ratings; see [Lexical analysis](lexical-analysis-guidelines.md).

## Localization and checks

Use the existing locale dictionaries for English, Russian and Japanese. Localize headings, advice, legends, accessible labels and loading/error messages. Keep calculation rules independent of translated text.
Check narrow and wide layouts, all rating states, empty data, cached reopen, refresh failure and navigation during loading.
Run npm run build:ts and npm run check. Browser layout and real-library checks remain necessary because jsdom does not verify visual layout.
