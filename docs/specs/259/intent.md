# Intent for #259: Pause doesn't work as planned

This is the intent comment on the issue, with its open questions settled. Nobody has answered them
on the issue yet. The answers below are this spec's decisions, and **the owner still has to
confirm them**. Each one is marked as an assumption.

## Summary

Pausing a pipeline should stop new work from coming in, but let every item already in flight run
through to the end of the pipeline. Today the item's current step finishes, and the item then sits
held before its next step.

## Type and rationale

Bug. Pause exists, but it doesn't do what the owner meant it to do, which is to empty a pipeline so
that a new version can be put in place. The user guide describes the current behaviour ("none of its
steps start… Steps already running finish"), so the guide must change along with the code.

## Problem or goal

**Reproduce:** run a pipeline with several steps. Let an item reach step 1, then press **Pause** on
the pipeline. Step 1 finishes, and the item stays running/held at step 2 until **Resume**.

**Cause:** in `src/core/engine.ts`, `dispatch()` has `if (this.onHold(p)) return;`. `onHold` and
`holdOf` treat a pipeline, project or global pause, and a focus, as a hold on every branch, not
just on intake. Triggers are already skipped while paused (`tick()` filters on `!this.onHold(p)`),
and so is a trigger's Check now (`checkTrigger`). That intake hold is the part to keep.

**Goal:** a paused pipeline takes in nothing new. Items it has already taken in keep starting steps
until they finish, or until they need the user.

## Affected areas

- `src/core/engine.ts`: `holdOf`/`onHold`, `dispatch`, trigger polling, `checkTrigger`,
  `checkNow`, `runAgain`, `cancel`, `pollConnector`, `fireSchedule`.
- `src/renderer/pages/work/types.ts` (`holdReason`) and `work/Inspector.tsx`: the "Held: the
  pipeline … is paused" box.
- The Pause/Resume buttons' tooltips and a new draining note: `home/PipelineRows.tsx`,
  `Pipelines.tsx` and `App.tsx`.
- Wording in the Assistant (`Assistant.tsx`), the CLI help (`src/cli/index.ts`) and the command
  summary (`engine-commands.ts`).
- `docs/USER-GUIDE.md` and `docs/SPEC.md`.
- Engine tests under `test/`.

## Acceptance

- While a pipeline is paused, an item already in flight runs every remaining step through to done.
- Triggers aren't checked and no new items are taken in while it is paused.
- **Resume** brings normal intake back.
- **Pause before this step**, Ask me, Needs you, **Most items at once** and the machine's limit
  still apply.
- The Help text and the Live/Work held messages describe the new behaviour.

## Open questions, with this spec's answers (owner to confirm)

1. **Should Pause all and a project's pause drain in the same way, or still stop all steps?**
   *Assumption:* they still stop every step, as they do today. Pause all is the kill switch for
   runaway AI spend, and a project's pause is its smaller version. Only a pipeline's own **Pause**
   drains. A pipeline outside an `ns run --only` focus also stays fully held, because the focus
   means "run only these".
2. **Should Start now and test items still be blocked while the pipeline is paused?**
   *Assumption:* no.
   - **Start now** works on any item in a paused pipeline. That item is already in flight, so it is
     draining anyway.
   - **Test items** can be made and run. That way the new version can be tried while the old work
     drains and before intake is turned back on. Test items still stop before every action.
   - **Run again**, and **Cancel → Cancel and run again**, make a new real item, which counts as
     intake. They are refused with "This pipeline is paused. Resume it first."
3. **Should the UI show when a paused pipeline has finished draining?** *Assumption:* yes. Next to
   **Resume** on its Home/Pipelines row and on its canvas, a paused pipeline shows either how many
   items are still in it, or that it is empty.
4. **Is there still a way to stop everything at once?** *Assumption:* yes. **Pause all** (or a
   project's pause) still holds every step. To hold one pipeline's items at their next step, use
   **Stop**. Stop already does that, and it is unchanged.
