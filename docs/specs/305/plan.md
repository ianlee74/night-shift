# Plan for #305

Start from main after #306 (PR #307) has merged. If it hasn't, start from main and expect
conflicts in the schedule schema, `isDue`/`nextSlot`, validate.ts's schedule checks, the
Inspector's schedule fields and `tipOf`. Run `npm run typecheck` and `npm test` before each commit.

1. **Schema.**
   - Files: `src/core/graph.ts`, `src/renderer/pages/pipeline/types.ts`.
   - Add `"ai"` to `Trigger.kind`, and the optional `prompt`, `model` and `perRun` (1–50), each
     with its `.describe()` and no default.
   - Export `scheduled(t)`.
   - Mirror the fields in the renderer `Trigger`.
   - Extend `test/trigger-description.test.ts` with the AI-kind cases.
   - Check: the tests pass, and `npm run typecheck` finds every exhaustive kind switch that needs
     a branch.

2. **Store query.**
   - File: `src/core/store.ts`.
   - Add `recentTitles(pipeline, trigger, sinceMs, limit)`: titles of non-test work items from
     that trigger, newest first.
   - Check: covered by the recent-titles engine test in step 3.

3. **Engine: fire, hold, postpone, Run again.**
   - File: `src/core/engine.ts`.
   - Refactor `routeOf` to `routeOfModel(model, task)`, and have `routeOf` call it.
   - Add `fireAi` as specified: hold checks, prompt filling, the recent titles, the schema with
     `max(cap)`, `askFull` with the pipeline meta, the pause check after the answer, and the
     per-row key, repeat and space handling.
   - Move the step path's block classification (~1857) into a `heldBy(e)` helper, used by both
     paths.
   - Add the `aiHeldUntil` map:
     - `fireAi` restores `last_poll`, records the map entry and rethrows the block;
     - `startCheck`'s catch shows "Waiting: …" and leaves `last_poll` alone for a
       `ProviderBlocked`;
     - `pollDue` skips a held trigger unless forced;
     - `triggerTimes` reports the held-until time as `next`.
   - Switch the timing checks (~2029, ~2051) to `scheduled(t)`. Make `heldByLimit` never exempt
     `ai`. Make Run again (~2950, ~2958) treat `ai` like a schedule and take back the `writes`
     fields from `data`.
   - Add the `describe("AI triggers")` block to `test/graph-engine.test.ts`.
   - Check: all the cases listed in spec.md pass, and the existing schedule tests pass unchanged.

4. **Validation.**
   - File: `src/core/validate.ts`. `src/core/requirements.ts` stays unchanged, and a test proves
     it.
   - Run the schedule block for `scheduled(t)`, with "AI trigger" wording. Add the AI-only
     errors and warnings, and make the connection, reply, react, untrusted and repo checks handle
     `ai`.
   - Add `test/ai-trigger-validate.test.ts`.
   - Check: the new tests pass; every sample validates with no new problem and keeps its
     `graphHash`.

5. **Inspector and canvas.**
   - Files: `src/renderer/pages/pipeline/Inspector.tsx`, `boxes.ts`, `diagram-model.ts`,
     `fields.ts`.
   - Move the schedule timing fields into a `ScheduleWhen` component.
   - Add the **AI on a schedule** kind and the AI fields (labels in design.md). Clear the fields
     on a kind switch.
   - Make the header tag and the **Check now** tooltip depend on the kind.
   - Add the `tsub`/`tipOf` AI branch, `subOf`'s "AI trigger", and the `data` field offer.
   - Extend `test/box-tips.test.ts`.
   - Check: the tests pass. By hand (`npm run dev`): add a trigger, pick **AI on a schedule**, set
     an interval, a prompt, a `topic` field and a key, then save. The canvas shows
     `AI trigger · auto` and the hover text. **Check now** makes items from a real provider, and
     the Inspector shows "Waiting: …" when the provider is paused.

6. **Designer and catalog.**
   - Files: `src/skills/catalog.ts`, `src/host/designer.ts`, then `npm run skill:catalog` →
     `skills/night-shift-pipeline/reference/catalog.md`.
   - Check: the catalog freshness test passes, and `catalog.md` lists `prompt`, `model`, `perRun`
     and `kind: ai`.

7. **Docs.**
   - Files: `docs/USER-GUIDE.md` (the new "AI on a schedule" section under Triggers, as in
     design.md, plus a line in "On a schedule" pointing to it), `docs/SPEC.md` (the trigger kinds,
     `fireAi`, the postponement and cost records) and `docs/PIPELINE-GRAPHS.md` (the trigger kinds
     list).
   - Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass, and `npm run typecheck`
     and `npm test` pass in full.
