---
issue: 293
type: Feature
risk: low
files_touched:
  - src/renderer/pages/home/bulk.ts
  - src/renderer/pages/home/PipelineRows.tsx
  - src/renderer/pages/Pipelines.tsx
  - src/renderer/styles.css
  - test/pipeline-bulk.test.ts
  - docs/USER-GUIDE.md
---

# Spec for #293: Stop and pause all

## Goal

One click stops, or pauses, every pipeline the Pipelines list shows, instead of pressing Stop or
Pause on each row. The set is exactly the rows in view: the chosen project's pipelines, or all of
them while all projects are shown.

## Scope

- Two buttons, **Stop all listed** and **Pause all listed**, in a small bar above the table on the
  Pipelines page.
- They call the existing per-pipeline commands `pipeline.stop` and `pipeline.pause` once for each
  qualifying pipeline, from the renderer, one after another. No new host command.
- **Stop all listed** asks for confirmation first.
- Pure helpers that pick the qualifying pipelines, with unit tests.
- The user guide's Pipelines section (and the pause notes in "How work runs") describe them.

## Non-goals

- **Start all** / **Resume all**. The buttons never change into these.
- The buttons on Overview (Home), which shares `PipelineRows`. They're opt-in through a prop that
  only the Pipelines page passes.
- Per-project-group buttons (#292 groups the list by project; they can follow from it).
- Any change to the header's **Pause all** (`app.pause`), the Settings page's **Pause all work**, or
  to `pipeline.stop` / `pipeline.pause` themselves.
- A bulk host command, CLI command or Assistant skill.

## Behaviour

### Which pipelines qualify

Computed from the rows shown, after the project filter (`project.has(r.id)`), at the moment of the
click:

- **Stop:** `r.running`. This includes running pipelines that are paused (Stop also lifts their own
  pause, as the per-row Stop does). Stopped pipelines are skipped.
- **Pause:** `r.running && !r.paused && r.heldBy !== "focus"`. The same rule as the per-row Pause:
  stopped pipelines can't be paused, paused ones are already paused, and a row held by
  `ns run --only` shows no Pause button. (A row with `heldBy: "focus"` and `paused: true` is already
  paused, so it is skipped by `!r.paused`.)

### The bar

- Shown only when `PipelineRows` gets `bulk` and the list has at least one row (the empty state,
  "No pipelines yet. Make one.", has no bar).
- Right-aligned above the table: **Pause all listed**, then **Stop all listed**.
- **Pause all listed** is disabled when no row qualifies for Pause; **Stop all listed** when no row
  qualifies for Stop. Both are disabled while any toggle (per-row or bulk) is in progress, the same
  `busy` flag the row buttons use; the row buttons are disabled during a bulk action too.
- Tooltips:
  - Pause, enabled: `Pause the N running pipelines listed: they take in nothing new; items already in them run through to the end. Unlike Pause all at the top, this sets each pipeline's own pause.`
  - Pause, disabled: `Nothing listed to pause: only running pipelines that aren't paused can be paused.`
  - Stop, enabled: `Stop the N running pipelines listed: nothing new comes in, and their items wait where they are.`
  - Stop, disabled: `Nothing listed to stop: every pipeline listed is already stopped.`
  - `N pipelines` reads `1 pipeline` for one.

### Pause all listed

Calls `pipeline.pause` for each qualifying pipeline, in list order, without asking. Then reloads the
rows.

### Stop all listed

Asks with `window.confirm`:
`Stop N pipelines? Nothing new comes in, and their items wait where they are until you start them again.`
(`1 pipeline` for one.) On Cancel nothing happens. On OK it calls `pipeline.stop` for each
qualifying pipeline in list order, then reloads the rows.

### Errors

Each call is tried even if an earlier one failed. If any failed, one error shows under the bar
(through the existing `Err` component): `Couldn't stop 2 of 5: Name A: <message>; Name B: <message>`
(or `pause`). The ones that succeeded stay changed. The rows reload either way.

## Edge cases

- **Project filter:** with a project chosen, pipelines of other projects are never touched, even
  though `pipeline.overview` returns them.
- **Rows change between render and click:** the targets come from the rows held at click time; a
  pipeline already stopped or paused by then makes a harmless no-op call (`setRunning(false)` /
  `setPipelinePaused(true)` on an already-stopped/paused pipeline).
- **A pipeline deleted meanwhile:** its call fails with an unknown-id error, reported as above; the
  rest go on.
- **Pause all (header) is on:** the bulk buttons still set each pipeline's own state. The header
  pause is unaffected, and the guide says so.
- **Stopped and paused pipeline** (paused with `ns pipeline pause` while stopped): neither button
  touches it.
- **Not reviewed / pipelines with problems:** Stop and Pause don't check either, so they qualify like
  any other running pipeline.
- **Many pipelines:** calls are sequential; a few dozen local IPC calls is fast enough, and each
  sends its own change event, which the reload at the end settles.

## Tests that prove it

New `test/pipeline-bulk.test.ts`:

- `stoppable(rows)` returns only running rows (including running-and-paused), in list order.
- `pausable(rows)` returns running rows that aren't paused and aren't focus-held; skips stopped,
  paused, stopped-and-paused and focus-held rows.
- Both return `[]` for an empty list and for a list of only stopped rows.
- `bulkTitle` / count wording: `1 pipeline`, `3 pipelines`.
- `runBulk(ids, call)` calls every id even when one throws, and returns the failures with names and
  messages; the error text matches `Couldn't stop 1 of 3: …`.
- Source checks (the style of `test/pipeline-row-counts.test.ts`): `Pipelines.tsx` renders
  `<PipelineRows bulk />`; `Overview.tsx` renders `<PipelineRows />` without `bulk`; `PipelineRows.tsx`
  contains the labels `Stop all listed` and `Pause all listed` and uses `window.confirm` for stop.

Existing: `test/user-guide.test.ts`, `test/doc-links.test.ts` must still pass. `npm run typecheck`
and `npm test` pass.

Manual check in the app: with two projects, choose one, press **Pause all listed** → only its
running pipelines turn amber; **Stop all listed** → confirm → they turn red and both buttons are
disabled; choose all projects → the buttons cover the rest; Home shows no bar.

## Risks

- **Merge overlap with #292**, which reworks `PipelineRows` to group by project. Keeping the
  selection and run logic in `bulk.ts` and the bar as a small block above the table keeps the
  conflict to a few lines. Whichever lands second rebases its markup.
- **Confusion with the header's Pause all.** Mitigated by the "listed" labels, the tooltip wording
  and a guide note.
- **Stop is saved in each pipeline** (and exported with it), so a mistaken Stop all is sticky:
  mitigated by the confirmation. There is no undo; Start on each row (or a later Start all) brings
  them back.
- **Partial failure** leaves a mixed state; the error names the ones that failed.
