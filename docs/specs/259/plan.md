# Plan for #259

Build the steps in this order. After each one, run `npm run typecheck` and `npm test`, and both
must pass. Step 1 is the one exception: it adds tests that are meant to fail until step 2.

1. **Reproduce.** Add `test/pause-drain.test.ts`, with the two-step fixture and tests 1–7 from the
   spec.
   Check: test 1 (drains) fails on the current code, because the item stops after step `a`. Test 3
   (Pause all and a project's pause) already passes.

2. **Step hold in the engine** (`src/core/engine.ts`):
   - Add `stepHold(p)`, and use it in `dispatch()` in place of `onHold(p)`.
   - Add `holdMessage(hold)`, taken from `checkTrigger`, and use it there.

   Check: tests 1, 3, 4, 5 and 6 pass. In `test/projects-engine.test.ts`:
   - Rewrite "holds a test item and a forced item" as the spec says ("doesn't hold a test item in a
     paused pipeline": its branch is `paused` before Tell, and after `release` it is done). The
     old assertions (`stepRuns` empty) still hold for an action-only pipeline, so they prove
     nothing. Replace them.
   - Rename "takes in and starts nothing for that pipeline" to "takes in nothing for that
     pipeline".

3. **Close the intake gaps** (`engine.ts`):
   - `checkNow` throws `holdMessage` when held.
   - `pipeline.check-now` in `src/host/engine-commands.ts` wraps the error in `bad(...)`.
   - In `pollConnector`, `space` is false when `onHold(limit)` and the connector isn't one-pass.
   - `fireSchedule` returns before making items when it is held after its read.
   - `runAgain` throws `holdMessage` when held.
   - `cancel(id, { again: true })` checks the hold first.

   Check: tests 2 and 7 pass. The existing `graph-engine.test.ts` check-now and cancel tests still
   pass.

4. **Held box** (`src/renderer/pages/work/types.ts`, `work/Inspector.tsx`): remove the
   `pipelinePaused` parameter and branch from `holdReason` and from its caller. Update
   `test/hold-reason.test.ts`.
   Check: the hold-reason tests pass, and typecheck (web) passes.

5. **Draining note:**
   - Add `src/renderer/pages/pipeline/drain.ts` (`drainLabel`) and `test/drain-label.test.ts`.
   - Render the note in `home/PipelineRows.tsx` (after Resume) and in `Pipelines.tsx` (after the
     canvas Resume), as `design.md` says.

   Check: the unit test passes. In `npm run dev`, pause a pipeline with an item mid-way. The row and
   canvas show "Finishing 1", and then "Empty" once it is done.

6. **Wording:**
   - Tooltips in `PipelineRows.tsx`, `Pipelines.tsx` and `App.tsx` (add a title to **Pause
     <pipeline> only**).
   - `/pause` and `/start` replies in `src/renderer/assistant/Assistant.tsx`.
   - The `pipeline.pause` summary in `src/host/engine-commands.ts`.
   - The help line in `src/cli/index.ts`.

   Check: `grep -rn "not even Start now" src docs` finds nothing. Tests that match these strings
   still pass. If an Assistant test asserts the old `/pause` text, update it.

7. **Docs:**
   - `docs/USER-GUIDE.md`: every item in `design.md` → "docs/USER-GUIDE.md changes".
   - `docs/SPEC.md`: the "Running" bullet (~204–209) gets the intake hold, the step hold, the
     drain, Start now and test items in a paused pipeline, and Run again and check-now being
     refused. The focus line (~806) says that focus is a step hold.
   - `docs/PIPELINE-GRAPHS.md` (~302–303): Start now is held by the global pause, a paused
     project, a focus and the machine cap. Drop "a paused pipeline".

   Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass. Read the Pause paragraph
   once in the app's Help.

8. **Final check:** `npm run typecheck` and `npm test`, both green. Then do a manual run in
   `npm run dev`:
   1. Use a three-step pipeline and get two items into it.
   2. Press **Pause**. Both items finish, and the note goes from "Finishing 2" to "Empty".
   3. Make a test item. It runs and stops before its action.
   4. **Check now** is refused.
   5. Press **Resume**. New work is taken in at the next check.
   6. Press **Pause all** with an item mid-way. The item stays held at its next step.
