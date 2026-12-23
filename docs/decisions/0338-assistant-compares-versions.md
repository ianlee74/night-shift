# 0338: The Assistant reviews unsaved changes and compares versions (#338)

**What was built.** With a pipeline open, "review my changes" reports what the draft adds, removes and changes against the saved version; "compare 1.2.3 and 1.2.7" does the same for saved versions. `diffSettings` (`src/core/pipeline-diff.ts`) works out the differences. A new read command, `pipeline.diff {id, from, to?}`, compares saved versions. A plain question with an editor always carries `editor.changes` (with the checker's problems), plus `editor.changes-since` when it names one older version and the draft has unsaved changes. `versionTokens`, `pickVersions` and `planComparison` (`src/renderer/assistant/context.ts`) find the versions a question names. New AI rules cover reporting comparisons. USER-GUIDE and SPEC were updated.

**Decisions taken** (the intent's open questions were unanswered; these are assumptions for the owner to confirm):
- Code finds the differences and the AI only explains them. This limits what it can get wrong, and an unknown version gets a clear message instead of an invented answer.
- "Previous version" means the pipeline as saved now, which is what **Save** would replace.
- Plain questions are enough: no button, slash command, skill or `ns` command.
- Positions, descriptions, order, the sample record and the review mark aren't reported as changes, only named as ignored. Running is left out altogether.
- Schema defaults are filled in on both sides, so older versions don't show false changes.
- Each diff is at most 36,000 characters. Longer ones are shortened in stages, and marked `incomplete` once values are cut or changes left out. Secrets are removed before shortening, so a cut can't leave part of a key.
- A draft too large or secret-shaped to send whole is still reviewed from its changes. The saved pipeline goes with it, outside the attachment limit.
- At most three versions per question, oldest first. Version matching is deliberately narrow, so ordinary numbers aren't taken for versions.
- Build departures: the diff removes whole private key blocks, because the shared `scrub` matches only the header line; without `to`, `pipeline.diff` labels that side with the newest build but compares with the pipeline as saved; no attachment place is held back for the editor fallback any more.

**Alternatives turned down:**
- Having the AI compare two whole pipelines: they may not fit, and it could miss or invent changes.
- Extending the upgrade dialog's `upgrade-diff.ts`: it makes marks for drawings from renderer types, without values or limits, and changing it could alter that dialog.
- Cost and time in the comparison (**Versions… → Compare** has them), comparing two different pipelines, and working out wording like "the last two versions" (the AI asks for the numbers).

**Notes:** the build reported a clean typecheck and `npm test` passing (1947 passed, 7 skipped). Not checked by hand: answers from a real AI provider, `/run pipeline.diff` in the panel, and the new Help section.
