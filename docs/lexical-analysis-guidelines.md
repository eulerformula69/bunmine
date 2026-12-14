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

Run `npm run test:highlighter`, `npm run test:frontend` and the Python suite.
The Python suite checks that the comparative fixture matches live Sudachi.
The browser suite feeds those results and live Kuromoji through the player.
See [Subtitle pipeline](subtitle-pipeline.md) for rendering checks.
