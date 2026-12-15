---
issue: 259
type: Bug
risk: medium
files_touched:
  - src/core/engine.ts
  - src/host/engine-commands.ts
  - src/cli/index.ts
  - src/renderer/pages/work/types.ts
  - src/renderer/pages/work/Inspector.tsx
  - src/renderer/pages/home/PipelineRows.tsx
  - src/renderer/pages/Pipelines.tsx
  - src/renderer/pages/pipeline/drain.ts
  - src/renderer/App.tsx
  - src/renderer/assistant/Assistant.tsx
  - test/pause-drain.test.ts
  - test/projects-engine.test.ts
  - test/hold-reason.test.ts
  - test/drain-label.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - docs/PIPELINE-GRAPHS.md
---

# Spec for #259: Pause doesn't work as planned

## Goal

**Pause** on one pipeline drains it. Its triggers aren't checked and nothing new is taken in, but
every item it has already taken in keeps going, step after step, until it ends or needs you. Once
the pipeline is empty, the owner can change it (or put in a new version) and press **Resume**.

The answers to the intent's open questions are assumptions (see `intent.md`). The owner has not
confirmed them yet. In short:

- Pause all, a project's pause and an `ns run --only` focus still hold every step.
- Start now and test items run in a paused pipeline.
- Run again is refused.
- The UI shows when a paused pipeline is empty.

## Scope

1. **Two kinds of hold in the engine** (`src/core/engine.ts`):
   - **Intake hold.** This is the existing `holdOf(p)` / `onHold(p)`, unchanged: `all` > `project`
     > `pipeline` > `focus`. It gates trigger polling in `tick()`, a trigger's **Check now**
     (`checkTrigger`), and what `pipeline.live` and `pipeline.overview` report (`paused`,
     `pausedBy`, `held`, `heldBy`).
   - **Step hold.** Add `private stepHold(p): "all" | "project" | "focus" | null`. It returns:
     - `"all"` when `this.paused`;
     - `"project"` when the pipeline's project is in `pausedProjects`;
     - `"focus"` when a focus is set and doesn't include `p.id`;
     - `null` otherwise.

     A pipeline's own pause is **not** part of it. In `dispatch()`, replace
     `if (this.onHold(p)) return;` with `if (this.stepHold(p)) return;`.

     The precedence matters. A pipeline that is both paused on its own and outside the focus is
     held by the focus, so it does not drain. This is why `stepHold` is its own predicate, and not
     `holdOf(p) !== "pipeline"`.
2. **No intake that slips past the pause** (`engine.ts`):
   - `checkNow(pipelineId)` checks every trigger of a pipeline. It is behind `pipeline.check-now`,
     `ns pipeline check-now` and the Assistant's `/check`, and today it doesn't look at any hold.
     Before this change that was harmless, because what it took in was held at its first step. Now
     it would run. Give it the same hold check as `checkTrigger`: throw `holdMessage(hold)` when
     `holdOf(p)` is non-null. In `engine-commands.ts`, `pipeline.check-now` wraps that error in
     `bad(...)`, as `trigger.check-now` already does, so it shows as a plain refusal and not as an
     internal failure.
   - `pollConnector`: a check that was already under way when **Pause** was pressed must not take
     items afterwards. After `poll` returns, read the pipeline again (`limit` already does this).
     If `this.onHold(limit)` and the connector is **not** one-pass (`all` is false), pass
     `space = false` to every `take`. New items are then "left" at the source, and the cursor isn't
     advanced (the existing "left" path, as for **Most items at once**), so the first check after
     Resume finds them again.
     - `heldByLimit` returns false for a pipeline with no `maxItems`, so this raises no "Most items
       at once" message.
     - `leftBehind` is cleared by the next check that takes everything.
     - A **one-pass** connector (`gateway.onePassIntake`: live intake such as Slack Socket Mode, or
       `intake.onePass`) doesn't give an item twice. Its items, which arrived before the pause, are
       still taken (`all || …`, as today) and drain with the rest.
     - What `take` does without space is unchanged: re-reads, changes appended to items already
       open, and blocked re-checks.
   - `fireSchedule`: after its awaited read tool returns, if `this.onHold` holds the pipeline again,
     return without making items. A keyed schedule finds the same rows at its next firing after
     Resume. A firing that was due during the pause, or is lost to this race, isn't replayed. This
     matches what Pause does to schedules today.
   - Live intake (Socket Mode, folder watch) only wakes a check through `woken`, and `tick()`
     already filters out held pipelines, so it needs no change.
3. **Manual intake while paused** (`engine.ts`):
   - `runAgain(id)`: if `holdOf(p)` is non-null, throw the same message Check now gives. Factor
     that message out of `checkTrigger` as a `private holdMessage(hold)` and use it in
     `checkTrigger`, `checkNow`, `runAgain` and `cancel`.
   - `cancel(id, { again: true })`: check the same hold before cancelling anything. When it is
     held, throw, so the item isn't cancelled and then left without a run.
   - `testItem` is **not** refused. A test item made in a paused pipeline runs: it is not held by
     the pipeline's own pause, and it still stops before every action.
   - `startNow` is unchanged. In a paused pipeline the item runs anyway. Under Pause all, a
     project's pause or a focus it is still held, as today.
4. **Held box on an item** (`src/renderer/pages/work/types.ts`, `work/Inspector.tsx`). In
   `holdReason`, drop the `pipelinePaused` branch and its parameter, and update the one caller in
   `Inspector.tsx`. An item in a paused pipeline is not held. It runs, or shows why it waits
   (stopped, maxItems, Pause before), as it would in a pipeline that isn't paused. The `paused`
   (all), `projectPaused`, `focusHeld` and stopped branches stay.
5. **Draining note** (new `src/renderer/pages/pipeline/drain.ts`, `home/PipelineRows.tsx`,
   `Pipelines.tsx`):
   - Add `drainLabel(inFlight: number, needsYou: number): { text: string; empty: boolean }`, a pure
     function so it can be unit tested. Its labels are in `design.md`.
   - It is shown next to **Resume** whenever the pipeline's **own** pause is what holds it, and the
     pipeline is running:
     - On a row: `r.heldBy === "pipeline" && r.running`, from `inFlight` and `needsYou`. This is not
       `r.paused`, which is also true under Pause all, when the items are in fact held.
     - On the canvas: `live.data?.pausedBy === "pipeline"`, from `summary.active` and
       `summary.needsYou`.

     A pipeline held only by Pause all, a project's pause or a focus shows nothing new, because it
     isn't draining.
6. **Wording.** Change every sentence that says a paused pipeline starts no steps, or blocks Start
   now and test items:
   - the Pause/Resume tooltips in `PipelineRows.tsx`, `Pipelines.tsx` and `App.tsx` (the **Pause
     <pipeline> only** menu item gets a title);
   - the `/pause <pipeline>` reply and the `/start` "It's paused, though" text in `Assistant.tsx`;
   - the `pipeline.pause` summary in `engine-commands.ts`;
   - the `pipeline pause` line in `src/cli/index.ts`.

   The exact strings are in `design.md`.
7. **Docs.** Update these, so they describe the intake hold and step hold, the drain, and what
   Start now, test items and Run again do:
   - `docs/USER-GUIDE.md` (the list is in `design.md`);
   - `docs/SPEC.md` (the "Running" bullet at ~204–209 and the focus line at ~806);
   - `docs/PIPELINE-GRAPHS.md` (~302–303: "the global pause, a paused project, a paused pipeline
     and the machine cap still apply" drops "a paused pipeline", and adds the focus).

## Non-goals

- Pause all and a project's pause keep holding every step, so there is no "drain everything". If
  the owner wants that, it is a follow-up. One option is a second item in the **Pause all** menu.
- Stop is unchanged. It still holds items at their next step, unless they are started with Start
  now or are test items.
- Not fixed here: the Work page's held box offers **Start now** under Pause all or a project's
  pause (`startable: true`), but the engine still holds the item there. This is unchanged by this
  issue. It is noted so the change isn't mistaken for a regression.
- Nothing about AI-account (usage-limit) pauses, **Pause before this step**, Wait or monitors
  changes.
- No new saved state. `pausedPipelines` stays a setting, as today.

## Behaviour

| Situation | Triggers / Check now | New items (trigger) | Steps of items already in | Start now | Test item | Run again |
|---|---|---|---|---|---|---|
| Pipeline's own **Pause** | not checked / refused | none | **keep running to the end** | runs | made and runs | refused |
| **Pause all** | not checked / refused | none | held at next step | held | made, held | refused |
| Project paused | not checked / refused | none | held at next step | held | made, held | refused |
| Outside `ns run --only` | not checked / refused | none | held at next step | held | made, held | refused |
| **Stop** (unchanged) | not checked / refused | none | held at next step | runs | made and runs | allowed |

- **Inside a draining pipeline, these still hold as usual:** **Pause before this step** (and test
  items stopping before actions), Ask me, Needs you, a failed step's retries, **Most items at
  once**, **Steps at once**, provider and budget holds, Wait and monitors. An item blocked on one of
  these keeps the pipeline from being empty until you act.
- An item already "Waiting its turn" under **Most items at once** was taken in before the pause, so
  it runs when a place frees up. That is part of the drain.
- Items keep the graph version they started with, so editing and saving the pipeline while it
  drains doesn't change the items that are draining. New items (after Resume) and test items use
  the saved version.
- **Resume** lifts the intake hold. Each trigger is checked when it is next due, as today.
- Stopping a paused pipeline lifts its pause, as today. From then on its items are held by Stop.
- An engine restart keeps the pause (`pausedPipelines` is saved) and carries on draining.

## Edge cases

- **Paused while a check is running:** its results aren't taken. They are left, with the cursor
  kept, and found again after Resume (scope item 2).
- **Paused and outside the focus:** held at the next step (focus wins). Lifting the focus makes it
  drain.
- **Paused, then Pause all:** everything is held. Lifting Pause all goes back to draining.
- **An item at Needs you in a paused pipeline:** answering it lets it go on, through the remaining
  steps.
- **Run again while paused:** refused with "This pipeline is paused. Resume it first." Under Pause
  all it gives "Night Shift is paused. Resume it first.", and so on for each hold. **Cancel and run
  again** gives the same error before anything is cancelled.
- **Drain note at zero:** an item that has finished but is still being undone (cancel) isn't in
  flight, so it doesn't count. `inFlight` counts the `running` and `needs_you` stages only.
- **Items stopped before a step:** an item paused before a step (**Pause before this step**, or a
  test item before its action) stays in stage `running`. It counts under **Finishing N**, not
  under "waiting on you". The Finishing tooltip says so (`design.md`). Telling those items apart
  would need a paused-branch count in `runs.overview`, which is left out on purpose to keep the
  change small.
- **A test item made during the drain** keeps the pipeline from reading **Empty** until it ends or
  is cancelled.
- **Older engine without `needsYou`/`inFlight`:** the row shows no drain note.

## Tests

New `test/pause-drain.test.ts` uses the `projects-engine.test.ts` fixture style, with a **two-step**
pipeline: action `a` then action `b`. The connector's `poll` returns a list that the test controls.

1. **Drains:** tick once so the items are taken in and step `a` runs. Then
   `setPipelinePaused(id, true)`, add a new ref to the poll list, and settle. Every first item
   reaches `done`, `b` was sent for each, and no item exists for the new ref. After
   `setPipelinePaused(id, false)` and settle, the new ref is taken in.
2. **Check now refused, Run again refused:** while paused, `checkTrigger` and `checkNow` both
   reject with "This pipeline is paused", and `checkNow` takes in nothing. `runAgain` on a done item throws the same message.
   `cancel(id, { again: true })` throws and leaves the item's stage unchanged.
3. **Pause all and a project's pause still hold steps:** the same setup as test 1, with
   `setPaused(true)` (and in a second case `setProjectPaused`). After step `a`, the item stays
   `running`, `b` is never sent, and `stepRuns` has only `a`.
4. **Focus wins over the pipeline's pause:** the pipeline is paused and also outside
   `setFocus([other])`. The item doesn't run `b`. After `setFocus(null)` it drains to done.
5. **Pause before still applies:** `b` has `pauseBefore: true`. While paused, the item stops before
   `b` with status `paused`. `release` lets it finish.
6. **Test item in a paused pipeline:** a test item made after Pause reaches its first action and
   stops before it. Its branch has status `paused`, with the reason "Paused before A (a test
   item).", where today it stays `ready`. After `release({ branch })` and settle, it runs `a`,
   stops again before `b`, and after a second release it ends `done`.
7. **A check under way when paused takes nothing:** the poll is made to await a promise the test
   controls. Start the check, pause, release the poll. No new items appear, and the trigger's cursor
   is unchanged.

Changed:

- `test/projects-engine.test.ts`:
  - "holds a test item and a forced item" becomes "doesn't hold a test item in a paused pipeline".
    Its only step, `tell`, is an action, so the test item still has no `stepRuns`. Assert instead
    that its branch is `paused` with the reason "Paused before Tell (a test item).", and that after
    `release` and settle it is `done` and `pw: [test] held` was sent. (Under the old code the
    branch stays `ready`, so this assertion fails before the change.)
  - "a pipeline paused while stopped stays held when started; resume runs it" keeps its intake
    assertions, which are unchanged.
  - "takes in and starts nothing for that pipeline" becomes "takes in nothing for that pipeline".
- `test/hold-reason.test.ts`:
  - Remove the pipeline-pause case.
  - Add "an item in a paused pipeline isn't held": `holdReason` returns null for a running
    pipeline when only the pipeline is paused.
  - Keep the all > project > focus > stopped ordering.

New `test/drain-label.test.ts`: `drainLabel(0, 0)`, `drainLabel(3, 0)`, `drainLabel(2, 2)` and
`drainLabel(3, 1)` return the labels in `design.md`.

`test/user-guide.test.ts` and `test/doc-links.test.ts` must still pass. Run `npm run typecheck` and
`npm test`.

## Risks

- **Spend:** pausing one pipeline no longer stops its AI spend. Its items carry on. The tooltips
  and the guide must say so, and must point to **Stop** (holds this pipeline's items) and **Pause
  all** (holds everything) for that.
- **Intake race:** a check already under way when Pause is pressed could take in new items, which
  would now run instead of waiting. Scope item 2 closes this for connector and schedule triggers.
  Test 7 covers the connector path.
- **Owner's answers:** the open questions are settled by assumption. If the owner wants Pause all
  to drain too, the change is small: move `"all"`/`"project"` out of `stepHold`. The guide wording
  would have to change again.
- **Existing behaviour some users rely on:** "Pause holds everything in this pipeline" was
  documented. Anyone who used Pause to freeze a pipeline must now use Stop. The guide's Pause vs
  Stop paragraph is rewritten to make this clear.
