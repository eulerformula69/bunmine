# Bunmine lexical analysis

## Playback

Sudachi supplies morphology through `/japanese/analyze` with
`morphologyOnly: true`. Each token has UTF-16 offsets, a surface form, a lemma,
a reading, part of speech and a contextual role. The default response still
includes the original candidate spans and derives its old `content` field
from the role for API compatibility.

Kuromoji maps its morphology to the same roles. The adapters use context
to distinguish an independent verb from an auxiliary after a connective,
and a noun from a grammar marker. For example, 仕舞う is auxiliary in
食べて仕舞う and lexical in 服を仕舞う. こと is grammatical in
食べることにする and lexical in 不思議なこと. The player uses the role
to decide whether the token is eligible for i+N.

Both adapters must recognize pronouns (代名詞) whether exposed as a primary
POS or a detail. Pronouns are nominal_function units: eligible for Anki
highlighting but excluded from i+N. Preserve POS details needed to identify
person names. Fix category-level rules rather than individual spellings.

## Candidates and matches

The player generates candidates on token boundaries. It records the lookup
form separately from the evidence for the span. Lookup forms are exact,
lemma, normalized and explicit orthographic variant. Span evidence is a word,
a conjugation, a nominal compound, a verbal noun, a case expression or a
discourse formula.

A compound can include suffixes and a nominalized verb stem. A case
expression requires a nominal group, one supported case particle and a
predicate. The player looks up the dictionary form of that predicate.
A particle that starts a separate clause, a gap or punctuation stops the
candidate. Recognized conjugation tails can extend the highlight beyond the
word or expression.

The player examines all matching candidates. Visual overlaps use a
deterministic greedy selection by span evidence and lookup form, then
position, lexical coverage and key. For the same dictionary form, a
conjugation can extend the highlight. Anki status supplies the chosen
match's color. It does not set the rank.

## Subtitle colors

Keep the Anki status palette consistent across the player and Anki-facing UI.
Do not redesign status colors solely for subtitle aesthetics. The default
unknown vocabulary color is white (#FFFFFF); grammar and symbols share a
configurable neutral gray (#A0A0A0). Particles, auxiliaries, punctuation,
brackets, arrows, speaker labels and recognized person names use the neutral
color. Keep particles and auxiliaries linguistically distinct even when they
share a color. Unknown vocabulary and neutral symbols must not be conflated.
Known lexical spans retain their Anki status color except at neutral spans.

Morphological roles, visual highlighting and comprehension coverage are
separate concerns. A color change must not change i+N eligibility.

## Comprehension

A match gives the indices of the specific lexical units it covers.
A verb match covers the verb, even when its visual span includes auxiliaries.
A supported compound or case expression can cover its constituent lexical
units. A normalized or variant-only case expression has visual evidence
only. A single token can still match through its normalized or variant form.

For each group of covered units, the player picks the best-supported entry.
The i+N policy uses the learned entries among those matches. Overlap in the
visual layer does not cancel evidence for independently learned units. For
example, a new 気をつける can set the highlight color while learned 気 and
つける still cover their respective units.

Young and mature count as learned. New, learning and suspended do not.
The kana option controls whether kana-only units count. Repeated unknown
occurrences count separately. An empty analysis or an unaccounted Japanese
span leaves the label empty and the subtitle visible.

Call `diagnoseSubtitleVocabulary(text, { includeKanaWords: true })` from
`highlighter/anki-highlighter` to get the analysis source, token roles and
lemmas, candidate matches, status, selected highlights, coverage and the
reason each unit counts or does not count. The playback path does not build
the diagnostic result.

Speaker labels are subtitle metadata, not spoken vocabulary. Exclude them
from i+N and render them neutrally regardless of dictionary recognition.
Recognize leading parenthesized Japanese names with ASCII or full-width
parentheses, including after opening quotation brackets, for example
(祐一), （祐一）, 〈(あゆ) …〉, 《（あゆ）…》 and 「(あゆ) …」.
Use original UTF-16 offsets for rendering and counting.

Within spoken dialogue, exclude person names identified by proper-noun
(固有名詞) and person-name (人名) POS details. Do not exclude all proper nouns:
geographical names follow ordinary vocabulary rules. Users should not need
Anki cards for every character to reach i+0. The diagnostic should distinguish
speaker labels and person names from unknown vocabulary.

Speaker-label detection is heuristic: short parenthesized Japanese text at
the start of a line can be mistaken for a label. Rare or ambiguous names
inside dialogue may not be recognized. Incomplete analysis must remain
conservative rather than silently declaring a subtitle i+0.

## Vocabulary report

The report uses Sudachi roles and the same normalization as the player.
It tries surface, lemma, normalized form and variant in that order. When
Anki and known-basic both have the same key, the report shows the Anki
status. The player can treat that key as learned through known-basic.
The report groups individual tokens and keeps its worksheet status filters.
An optional auxiliary category also includes grammar forms and interjections.
An optional particle category includes particles. Old report inputs without
roles retain the earlier filters for compatibility.

## Limits and checks

Sudachi and Kuromoji can split compounds differently or choose a different
lemma. For example, Kuromoji can choose 降りる in 雨が降りそうだ,
where Sudachi chooses 降る. The player uses the Sudachi result when it
arrives. The shared corpus tests that transition and compares the lexical
result for both engines.

A case pattern and a matching card show that a span is a possible expression.
They cannot distinguish an idiom from every literal object and verb pair.
The Anki snapshot groups normalized spellings and lacks the sense information
needed to separate homonyms. An expression dictionary or richer card fields
would change what evidence the player can use. Unknown idioms can still count
as separate lexical occurrences.

Regression coverage should include pronouns (これ, いつ and related forms),
particles and auxiliary endings, unknown vocabulary versus punctuation,
speaker labels with nested opening brackets, recognized person names versus
geographical names, and both morphology engines. Check that neutral spans
do not change lexical coverage and that speaker metadata alone cannot raise
i+N. Verify the TypeScript build (npm run build:ts) after changing token
interfaces or POS fields. These are required checks, not evidence that
all cases have already been tested.

Run `npm run test:highlighter`, `npm run test:frontend` and the Python suite.
The Python suite checks that the comparative fixture matches live Sudachi.
The browser suite feeds those results and live Kuromoji through the player.
See [Subtitle pipeline](subtitle-pipeline.md) for rendering checks.

## Series vocabulary coverage

The Tools panel is separate from the Excel report above. It uses shared lexical matches, learned indices and countReason with kana enabled. Young, mature and Known Basic count as learned; Known Basic overrides the effective status to mature. Repeated occurrences count separately. Shared rules exclude speaker labels, recognized person names and non-counting grammatical units.
Exclude incomplete analysis rather than declaring it i+0. Aggregate occurrence and cue counts across episodes instead of averaging percentages. Distinguish lexical coverage from actual comprehension and mining candidates from guaranteed useful cards.
See [Vocabulary coverage](vocabulary-coverage.md) for formulas, cache implementation, rating thresholds and regression checks.
