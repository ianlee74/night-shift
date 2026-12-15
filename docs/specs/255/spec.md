---
issue: 255
type: Feature
risk: medium
files_touched:
  - src/renderer/pages/pipeline/selection.ts
  - src/renderer/pages/pipeline/GraphCanvas.tsx
  - src/renderer/pages/pipeline/graph.css
  - src/renderer/pages/pipeline/geometry.ts
  - src/renderer/pages/pipeline/layout.ts
  - src/renderer/pages/pipeline/NewPipeline.tsx
  - src/renderer/pages/Pipelines.tsx
  - test/canvas-selection.test.ts
  - test/auto-arrange.test.ts
  - test/subpipelines.test.ts
  - test/fixtures/auto-arrange-before.json
  - docs/USER-GUIDE.md
  - docs/PIPELINE-GRAPHS.md
  - docs/SPEC.md
---

# Spec for #255: Multi-select and pipeline, sub-pipeline rearranging

## Goal

In Edit mode on the pipeline canvas you can:

- select several boxes and drag them as one, keeping their spacing exactly;
- drag a sub-pipeline's dashed frame by its border to move the marker and every step in the frame.

**Auto-arrange** also gives each sub-pipeline a band of its own below the main flow, with clear space
round its frame. It leaves room for output tags, so no box, tag or frame lands on a marker or on
another frame.

The answers to the intent's open questions are assumptions (see `intent.md`). The owner has not
confirmed them.

## Scope

1. **Selection model.** `Sel` in `GraphCanvas.tsx` gains `{ kind: "boxes"; ids: string[] }` for two
   or more boxes (triggers, steps and markers in any mix). A selection that drops to one box becomes
   that box's own kind (`step`, `trigger` or `sub`). With none left it becomes `null`. Pure helpers
   in a new `src/renderer/pages/pipeline/selection.ts` handle it, so it can be unit tested:
   - `selIds(sel)`: the box ids a selection covers. A line covers none; one box covers itself.
   - `toggle(sel, ids, kindOf)`: adds the ids, or takes them all out when they are all selected
     already. It returns the right `Sel` shape.
   - `boxesIn(boxes, rect)`: ids of boxes the rectangle touches (any overlap counts).
   - `frameIds(p, subId)`: `[subId, ...subMembers(p, subId)]`.
   - `moveBy(boxes, ids, grabbed, to)`: snaps the grabbed box's new top-left to the 10px grid and
     moves every id by that same delta. It returns `Record<id, {x, y}>`. Other boxes are **not**
     snapped one by one, because auto-arranged `y` values aren't on the grid and their spacing must
     be kept.
   - `applyMoves(p, moves)`: a new pipeline with those positions on steps, triggers and
     sub-pipelines.
   - `withoutBoxes(p, ids)`: deletes the boxes. Sub-pipelines go first, through `withoutSub`, which
     draws their lines again. Then steps and triggers go, with every line to or from them.
2. **Canvas interactions** (`GraphCanvas.tsx`, Edit mode only). The details are under Behaviour.
3. **One draft change per move.** `onMove(id, x, y)` is replaced by
   `onMoveMany(moves: Record<string, {x, y}>)`. `Pipelines.tsx` applies it with a single `update`
   (via `applyMoves`). Calling `update` several times in one pointer-up would keep only the last
   call, because `update` clones the `p` it closed over.
4. **Multi-selection inspector** (`Pipelines.tsx`). It shows "N boxes selected", the boxes' names
   and **Delete N boxes**.
5. **Shared frame rectangle.** `frameOf(boxes)` and `FRAME_PAD = 16` move from `GraphCanvas.tsx`
   into `geometry.ts`. They return `{x, y, w, h}` round the boxes, padded by 16px. The canvas, the
   layout and the tests all use them. Add `tagsWidth(names: string[])` to `geometry.ts` too: an
   estimate of how far a port's tags reach to the right of the box. It is `8` (gap), plus per tag
   `18 + ceil(6.5 × characters)`, plus `4` between tags.
6. **Auto-arrange in bands** (`layout.ts`):
   - The main flow is laid out first by the existing algorithm (steps 1 to 4 unchanged). It holds
     the triggers and every step that is not a sub-pipeline member. Markers are no longer part of
     it.
   - Each sub-pipeline, in file order (`subsOf`), is then laid out by the same algorithm as its own
     graph. Its marker is in column 0, followed by its `subMembers`. A step that is a member of
     more than one sub-pipeline goes in the first one's band only. Only lines with both ends in the
     band count. Lines from a sub-pipeline step back to a main-flow step are left to the router, as
     loops are today.
   - **Column spacing leaves room for tags.** The gap after a column is
     `max(80, widest tag reach in that column + 24)`, where the reach comes from `tagsWidth`. A
     column whose boxes have no tags keeps today's 80px (`COL = W + 80`). **A pipeline with no
     sub-pipelines therefore gets exactly the layout it gets today.**
   - **Bands stack downward.** Each band starts at `x = 0`. Its top is placed so that its frame
     (16px padding) is at least `BAND_GAP = 48` px below everything above it: the boxes of the
     main flow, and the frame of the band before. Positions are rounded to whole pixels, as now.
   - When the main flow is empty, the first band starts at `y = 0`.
7. **New pipeline preview** (`NewPipeline.tsx`). `arranged()` also places sub-pipelines, and a
   marker with no `x`/`y` also triggers arranging. `sizeOf` counts markers. Today markers with no
   place fall back to `0, 400 + i × 140` from `boxes.ts`, which can land on steps.
8. **Docs.** `docs/USER-GUIDE.md` (see `design.md`), the `arrangeTip` text in `Pipelines.tsx`, the
   Auto-arrange line in `docs/PIPELINE-GRAPHS.md` (line 344) and the Edit line in `docs/SPEC.md`
   (line 1105), and the header comments of `GraphCanvas.tsx` and `layout.ts`.

## Non-goals

- Multi-select in Live mode. Shift-click there acts as a plain click, and Shift-drag pans.
- Moving a group with the arrow keys, copy and paste, or aligning and distributing boxes.
- Deleting boxes with the **Delete** key. It still deletes only a selected line, as today.
- An undo stack. **Discard** stays the way back.
- Changing which steps belong to a frame (`subMembers`), or how lines are routed.
- Changing the layout of pipelines with no sub-pipelines.
- Measuring tags in the DOM. Layout stays a pure function, so the Assistant's diagrams and the
  site's diagrams (`diagram-model.ts`) keep using it unchanged.

## Behaviour

All of this applies in **Edit** only, unless it says otherwise.

| Gesture | Today | After |
|---|---|---|
| Press a box, no modifier, box not in a multi-selection | Selects it; dragging moves it | Same |
| Press a box that is in a multi-selection, then drag | n/a | Moves every selected box by the same snapped delta. The selection stays |
| Press a box in a multi-selection, release without dragging | n/a | Selects just that box |
| Shift-click, Ctrl-click or ⌘-click a box | Same as a plain click | Adds the box to the selection, or takes it out. No drag starts |
| Press a frame's border, no modifier | Pans the canvas | Selects the sub-pipeline, as a click on its marker does: SubInspector, hidden lines dashed, frame highlighted. Dragging moves the marker and all its member steps together |
| Shift/Ctrl/⌘-click a frame's border | Pans | Adds the marker and its members to the selection (or takes them out if all are in it) |
| Drag on empty canvas, inside a frame included | Pans | Same |
| Shift-drag on empty canvas | Pans | Draws a selection rectangle. On release, every box it touches is added to the selection |
| Click empty canvas | Clears selection | Same |
| Middle-button drag anywhere | Pans | Same |
| Press an output dot | Draws a line | Same. It never starts a group move |

- **Moving.** While a group or frame is dragged, every moving box is drawn at its new place (class
  `dragging`). Lines, tags and frames follow as they do for one box today. On release, if anything
  moved, `onMoveMany` is called once. A drag under the 4px threshold is a click.
- **Highlight.** Every selected box gets the existing `sel` style. A frame is highlighted (`sel`)
  when its sub-pipeline is selected, or when all of its frame ids are in a multi-selection.
- **Frame border.** Four strips, `gc-frame-edge`, each 10px wide and centred on the dashed border.
  Cursor: `move`. Tooltip: "Drag to move this sub-pipeline and its steps". The strips have no
  `data-node`, so a line dropped on one counts as dropped on empty canvas. Only the strips take the
  pointer, so the inside of a frame still pans. A box lying across a frame's border keeps the
  pointer, because boxes are drawn above the strips. In Live the strips take no pointer events.
- **Selection rectangle.** It is drawn as `gc-band` (accent border, faint accent fill) in canvas
  coordinates while dragging. It uses the same 4px threshold as a pan. Shift-drag that moves less
  than that is ignored.
- **Inspector with a multi-selection.**
  - Heading: "N boxes selected".
  - The boxes' names, in canvas order.
  - The hint "Drag any of them to move them all. Shift-click a box to add or take it out."
  - The button **Delete N boxes**. It removes them all in one draft change (`withoutBoxes`), then
    clears the selection.
- **Other places that read `sel`, under a multi-selection.**
  - `useViewing` reports only the pipeline.
  - `free()` puts new boxes below the others, with no anchor.
  - The scroll-into-view effect does nothing.
  - The Delete-key effect stays line-only.
  - Switching to **Live**, **Discard**, and an Assistant change each clear the selection. The last
    two already do.
- **Auto-arrange.** As in Scope 6. The **Auto-arrange** tooltip becomes: "Lay every box out in
  columns, the way its lines run, with branches spread evenly, lines kept clear of the boxes and
  each sub-pipeline in a band of its own below. Discard undoes it."

## Edge cases

- **A box in two selections.** A box can be a frame member and also selected on its own. The union
  of ids is moved once; no box moves twice.
- **The grabbed box.** Its snapped position sets the delta. With the frame border, the marker is
  the grabbed box.
- **Selection after a deletion.** If a selected box is deleted (Delete N boxes, or an Assistant
  change), ids that are no longer in the pipeline are dropped. Fewer than two left: the selection
  becomes a single box or `null`.
- **Renaming** a box's Id while it is one of many can't happen: the multi-selection has no Id
  field.
- **A sub-pipeline with no member steps.** Its frame is just the marker padded. Its border can be
  dragged, and it gets a band of its own.
- **A step in two sub-pipelines' `subMembers`.** Both frames are drawn round it, so they overlap;
  that can't be avoided. It is laid out in the first sub-pipeline's band, and the tests leave this
  pair out.
- **A step the main flow also reaches.** It is not in the frame, so it doesn't move with the frame
  (this is assumption 3) and it stays in the main band.
- **Pipelines with no triggers.** Steps nothing leads to stay in the main flow, as today.
- **A tag wider than its estimate.** For example, wide glyphs, or a font other than the app's.
  It can still overlap. The `+ 24` margin and the 48px band gap absorb small errors.
- **Shift-drag starting on a box** is a Shift-click on that box, not a rectangle.
- **Pressing a frame border while another sub-pipeline is selected.** It selects the frame's own
  sub-pipeline.

## Tests

No test renders `GraphCanvas` (there is no DOM test setup). So the logic lives in pure helpers that
are unit tested, and the pointer wiring is checked by hand (plan step 9).

- **`test/canvas-selection.test.ts` (new):**
  - `toggle` adds and removes ids. It collapses to a single-box `Sel` of the right kind at one id,
    and to `null` at zero.
  - `selIds` of a line is `[]`.
  - `boxesIn` counts a box the rectangle only touches, and leaves out one beside it.
  - `frameIds` is the marker plus `subMembers`, and leaves out a step the main flow reaches.
  - `moveBy` keeps every pairwise offset exactly, including boxes whose `y` is off the grid, and
    snaps the grabbed box to 10px.
  - `applyMoves` moves steps, triggers and markers, and changes nothing else (deep-equal apart from
    `x`/`y`).
  - `withoutBoxes` with a marker and its start step removes both and leaves no line pointing at
    either. With a marker alone it draws the lines again, as `withoutSub` does.
- **`test/auto-arrange.test.ts`:**
  - `arranged()` now includes markers, as boxes with one output.
  - `checkClean` additionally checks:
    - no box (markers included) overlaps another box;
    - no box outside a frame's ids overlaps that frame's `frameOf` rectangle;
    - frames are at least 48px apart, except for the shared-member case;
    - no port's tag rectangle (`x + W`, `tagsWidth` wide, one `ROW` high at the port) overlaps any
      box or marker other than its own box.
  - New cases:
    - a pipeline with three sub-pipelines whose outputs are sent from main-flow steps in several
      columns, with long names ("Sub-pipeline 12 retry later");
    - a sub-pipeline whose step leads back into the main flow;
    - one with no members;
    - two sharing a step.
  - The step 1 reproduction test (plan) must fail before the layout change and pass after it.
  - **No change without sub-pipelines.** For every sample pipeline with no `subpipelines`,
    `autoArrange` matches `test/fixtures/auto-arrange-before.json`. That fixture is recorded from
    today's code before `layout.ts` is touched.
- **`test/subpipelines.test.ts`:** the existing case still holds: the marker shares the trigger's
  `x` and sits left of its step. Add: the marker's `y` is below every main-flow box by at least
  `BAND_GAP + FRAME_PAD`.
- **`test/diagram-model.test.ts`** must pass unchanged. It compares against `autoArrange`.
- **`test/user-guide.test.ts`** and **`test/doc-links.test.ts`** pass with the guide changes.
- **Required checks:** `npm run typecheck` and `npm test`.

## Risks

- **The `Sel` change is broad.** Every consumer of `sel` (listed under Behaviour) has to handle
  `boxes`. TypeScript's narrowing on `kind` catches most of them. The `sel.kind !== "edge" ?
  sel.id` patterns are the ones to check.
- **Pointer layering.** The frame strips have to sit above the wires SVG and below the boxes, and
  must not break panning inside a frame or dropping a line on empty canvas. Only a hand check
  covers this.
- **Tag width is an estimate.** Layout can't measure DOM text, so an unusual font can still cause
  a small overlap.
- **Auto-arrange output changes for pipelines with sub-pipelines.** It also changes the Assistant's
  and the site's diagrams of those pipelines (`diagram-model.ts`). Saved positions change only when
  someone presses Auto-arrange. Pipelines without sub-pipelines are pinned by the fixture test.
- **Gesture conflicts.** Shift-drag used to pan, and anyone used to that loses it. Middle-button
  drag and plain drag still pan.
