# Plan for #251: Pipeline list sorting

1. **Comparator.** Add `src/shared/pipeline-order.ts` exporting
   `byPipelineName(a: { id: string; name?: string }, b: { id: string; name?: string }): number`
   as described in spec.md (trimmed name or id as key; `localeCompare(…, undefined,
   { sensitivity: "base", numeric: true })`; id tie-break). No imports from `src/core`,
   `src/host` or `src/renderer`, so both sides can use it.
   Check: `test/pipeline-order.test.ts` (step 2) passes.

2. **Unit test.** Add `test/pipeline-order.test.ts` with the cases in spec.md (case ignored,
   natural numbers, id tie-break both ways, blank or missing name, repeat sort is the same).
   Check: `npx vitest run test/pipeline-order.test.ts`.

3. **Host order.** In `src/host/engine-commands.ts`, `pipeline.overview`: build the rows as now,
   then `.sort(byPipelineName)`. Import with the `.js` extension
   (`../shared/pipeline-order.js`). Update the command's `summary` to say "in name order".
   Leave `src/core/store.ts` alone.
   Check: add a case to `test/projects-engine.test.ts` that saves pipelines whose id order differs
   from their name order, calls `pipeline.overview`, expects name order, renames one and expects
   it to move. Run it.

4. **Page order.** In `src/renderer/pages/home/PipelineRows.tsx`, line 51: append
   `.sort(byPipelineName)` after the project filter. Update the header comment to say rows are in
   name order. Import from `../../../shared/pipeline-order.js` (match how other renderer files
   import from `src/shared`).
   Check: `npm run typecheck` (web config); open Home and Pipelines in dev and see A→Z.

5. **Other callers.** Search for `pipeline.overview` in `test/`, `e2e/` and `src/cli/`; fix any
   assertion that depends on id order. `src/cli` needs no code change.
   Check: `npm test`.

6. **Docs.**
   - `docs/USER-GUIDE.md`, Home, the **Pipelines** bullet: "one row per pipeline, in name order
     (A to Z, case ignored): …".
   - `docs/USER-GUIDE.md`, `## Pipelines`: "lists every pipeline in name order (the same rows as
     Home: …)".
   - `docs/SPEC.md` §9 UI, Home: "one row per pipeline (`pipeline.overview`, sorted by name with
     `byPipelineName` in `shared/pipeline-order.ts`, id breaking ties)".
   Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

7. **Finish.** `npm run typecheck` and `npm test`, both clean. Commit.
