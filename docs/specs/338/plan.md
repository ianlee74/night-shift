# Plan for #338

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **The settings diff.**
   - Files: new `src/core/pipeline-diff.ts`, new `test/pipeline-diff.test.ts`.
   - Write `diffSettings` with the types in spec.md. Reuse `stableJson`, `outputsOf` and the box
     schemas from `src/core/graph.ts`, `scrub` from `src/shared/secrets-shape.ts` and `lineDiff` from
     `src/shared/diff.ts`.
   - Order of work inside it: prepare both sides, match and compare, scrub, then fit to size.
     Decide whether a field differs before scrubbing, so a changed secret is still noticed.
   - Leave `src/renderer/pages/pipeline/upgrade-diff.ts` alone.
   - Check: the new test passes, and `test/upgrade-diff.test.ts` passes unchanged.

2. **`pipeline.diff`.**
   - Files: `src/host/engine-commands.ts`, `test/versions.test.ts`.
   - Add it after `pipeline.version`, using `resolve`, `versionArg`, `e.runs.graphAt` and
     `s.getConfig`. The summary says it compares settings, and that `pipeline.compare` covers cost
     and time.
   - Check: the tests pass. In the Assistant, `/run pipeline.diff {"id":"…","from":"1.0.1"}` shows a
     result without asking for confirmation.

3. **The draft's changes, and the AI's rules.**
   - Files: `src/host/assistant.ts`, `test/assistant.test.ts`.
   - Read `editor.since`. Keep the draft's config even when it is withheld, so it can be compared,
     but never put it in the prompt itself.
   - Add `editor.changes` and `editor.changes-since` for asks with no skill.
   - Take the fallback `pipeline.show` out of the `MAX_ATTACH` count.
   - Mark entries with `incomplete` as truncated.
   - Add the comparison rules to `SYSTEM`, the draft rules for any ask with an editor and no
     skill, and the line in `EDIT_RULES`.
   - Update the comment at the top of the file.
   - Check: the tests pass, including the existing ones under "changes to the pipeline in the
     editor".

4. **Versions named in a question.**
   - Files: `src/renderer/assistant/context.ts`, `test/assistant-context.test.ts`.
   - Add `versionTokens`, `pickVersions` and `planComparison`, and `pipeline.diff` in `BY_ID`.
   - Check: the tests pass.

5. **Send them.**
   - File: `src/renderer/assistant/Assistant.tsx`.
   - In `question()`, read `pipeline.versions` for the candidates when there are tokens, call
     `planComparison`, and add its attachments, `since` and context sentence. Fill earlier pipelines
     into what room is left. Change the editor's context line.
   - Extend the `editor` type in `askAi` with `since?: string`.
   - Check by hand, with a provider set up, each question in design.md. **Sent with** lists the
     attachments named there. After each, the draft is unchanged and **Versions…** shows no new
     version.

6. **Docs.**
   - Files: `docs/USER-GUIDE.md` (see design.md) and `docs/SPEC.md`: the Assistant paragraph
     (`editor.changes`, `editor.since`, how versions are found) and `pipeline.diff` in the list of
     version commands.
   - Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass, and Help shows the new
     section.

7. **Final check.** Run `npm run typecheck` and `npm test`.
