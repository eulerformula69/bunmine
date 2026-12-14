# Bunmine lexical analysis

## Playback

Sudachi is the primary tokenizer. The player requests morphology from
`/japanese/analyze` with `morphologyOnly: true`. The response includes the surface,
lemma, normalized form, reading, part of speech, contextual role and UTF-16
span for each token. The default response still includes candidate spans for
clients that use the original API.

The Kuromoji adapter maps fallback tokens to the same lexical unit model.
Its dictionary marks some auxiliary verbs as independent. The adapter checks
the connective and verb together in those cases. For example, 仕舞う is an
auxiliary in 食べて仕舞った and a lexical verb in 本を仕舞った.

Both paths use one span builder and one Anki matcher in the player. The matcher
checks token boundaries, gaps and grammatical roles. It gives precedence to
complete phrase matches and ranks exact and lemma matches above weak token
variants. A longer span breaks ties within the same rank.

## Policies

- Highlight eligible Anki matches, including interjections. Auxiliary forms
  can retain their own highlight, for example when only しまう matches in
  食べてしまった. This match gives no credit for 食べる.
- Count unknown lexical occurrences. The kana setting controls whether
  kana-only lexical units count. Kana and kanji use the same role check.
- Keep the label empty when analysis is unavailable. Leave the subtitle visible.
- Keep young and mature as the learned Anki statuses. An exact learned
  expression can cover its constituent lexical units within the matched span.
- Count 学校、学校。 as two occurrences when 学校 is unknown. A distinct-lemma
  count would require a product decision and a way to distinguish homonyms.
- Use the Sudachi roles in the vocabulary report. The particle and auxiliary
  options still control the inclusion of those forms. The auxiliary option
  also includes interjections. The report groups single-token forms.

## Limits

Sudachi and Kuromoji use different dictionaries and may split compounds
differently. Exact Anki expression matches can span those token boundaries.
The matcher cannot infer all unknown idioms from morphology alone.

Anki snapshots group normalized spellings. Readings or senses for homonyms
with the same key require richer snapshot data. Candidate rank cannot recover
the distinctions that the snapshot removes. The report uses its own status
aggregation and exports token matches, so its counts can differ from i+N
even when it uses the same Sudachi classification.

## Checks

Run `npm run test:highlighter`, `npm run test:frontend` and the Python suite.
The lexical regression cases cover particles, auxiliary and independent uses,
interjections, compounds, conjugation, expression matches and UTF-16 spans.
See [Subtitle pipeline](subtitle-pipeline.md) for rendering checks.
