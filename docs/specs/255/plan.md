# Plan for #255

Build the steps in this order. After each one, run `npm run typecheck` and `npm test`, and both
must pass. Step 2 is the one exception: it adds tests that are meant to fail until step 4.

1. **Pin today's layout.** Before `layout.ts` changes, write a small throwaway script or a test that
   is run once. It records `autoArrange(p)` for every pipeline in `filledSamples()` that has no
   `subpipelines`, into `test/fixtures/auto-arrange-before.json`. In `test/auto-arrange.test.ts`,
   add the test "lays out pipelines without sub-pipelines exactly as before", which compares
   against that fixture.
   Check: the new test passes on the current code.

2. **Reproduce the overlap.** Make these changes in `test/auto-arrange.test.ts`:
   - Add markers to `arranged()`.
   - Add the frame, tag and band-gap checks to `checkClean`. They use `frameOf`, `FRAME_PAD` and
     `tagsWidth`, which are added to `src/renderer/pages/pipeline/geometry.ts` in this step.
   - Add the new sub-pipeline cases from the spec: three long-named sub-pipelines sent from several
     columns, a step that leads back, a sub-pipeline with no members, and two sub-pipelines sharing
     a step.

   Check: these new cases **fail** on the current `autoArrange`. Note in the commit message which
   checks fail (tag over a marker, a box inside a frame, frames too close). That answers the
   intent's screenshot question as far as the code can.

3. **Share the frame rectangle.** In `GraphCanvas.tsx`, replace the inline frame computation with
   `frameOf` from `geometry.ts`.
   Check: the tests pass, and the frames look the same in `npm run dev`.

4. **Auto-arrange in bands.** Refactor `autoArrange` in `src/renderer/pages/pipeline/layout.ts`:
   - Move steps 1 to 4 into an internal `layoutFlow(units, edges)` that returns positions relative
     to its own top-left.
   - Lay out the main flow (triggers and the steps that are not sub-pipeline members, no markers).
   - Then lay out each sub-pipeline band (its marker plus its `subMembers`, where the first
     sub-pipeline claims a step that two share).
   - Make column spacing aware of tags (`max(80, reach + 24)`) and stack the bands with
     `BAND_GAP = 48` between frames.
   - Update the header comment.

   Update `test/subpipelines.test.ts` with the band assertion.
   Check: every test from steps 1 and 2 passes, and `test/diagram-model.test.ts` and
   `test/subpipelines.test.ts` pass.

5. **Selection helpers.** Add `src/renderer/pages/pipeline/selection.ts` with `selIds`, `toggle`,
   `boxesIn`, `frameIds`, `moveBy`, `applyMoves` and `withoutBoxes`. Add `{ kind: "boxes"; ids }` to
   `Sel` in `GraphCanvas.tsx`. Write `test/canvas-selection.test.ts`.
   Check: the new tests pass, and typecheck shows every `sel` consumer that needs the new kind.

6. **Canvas gestures.** Make these changes in `GraphCanvas.tsx` and `graph.css`:
   - Turn `drag` into a group drag, `{ ids, grabbed, from, to, moved }`, drawn through `moveBy`.
   - Pressing a box with Shift, Ctrl or ⌘ toggles it. Pressing a box that is in the selection
     defers the collapse to a single box until release.
   - Add the four `gc-frame-edge` strips with pointer handlers.
   - Shift-drag on empty canvas draws the `gc-band` rectangle.
   - Replace `onMove` with `onMoveMany`, called once on release.
   - Highlight every selected box and every fully selected frame.
   - In CSS:
     - `.gc.edit .gc-frame-edge { pointer-events: auto; cursor: move }`, layered above the wires
       and below the boxes;
     - `.gc-band`.
   - Update the header comment.

   Check: typecheck passes. The by-hand checks follow in step 9.

7. **Page wiring and inspector.** In `src/renderer/pages/Pipelines.tsx`:
   - `onMoveMany` calls `update(g => applyMoves(g, moves))`.
   - Add the "N boxes selected" panel with **Delete N boxes** (`withoutBoxes`).
   - Handle `boxes` in `useViewing`, `free()`, the scroll-into-view id and `rename`.
   - The **Live** button clears the selection.
   - Drop selected ids that disappear from `p`.
   - Change the `arrangeTip` text.

   `src/renderer/pages/pipeline/NewPipeline.tsx`: `arranged()` places sub-pipelines too, and
   `sizeOf` counts markers.
   Check: typecheck and tests pass.

8. **Docs.** Make the `docs/USER-GUIDE.md` changes listed in `design.md`, plus the Auto-arrange line
   in `docs/PIPELINE-GRAPHS.md` (around line 344) and the Edit line in `docs/SPEC.md` (around
   line 1105).
   Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass.

9. **Hand check** in `npm run dev`, on a pipeline with two sub-pipelines, in Edit:
   1. Shift-click three boxes, then drag one of them. All three move and keep their spacing.
      **Discard** brings back the old positions in one go.
   2. Drag a frame's border. The marker and its steps move. The inside of a frame still pans.
   3. Shift-drag a rectangle over boxes. They are added to the selection.
   4. Drop a line on a frame's border. The **Send to a sub-pipeline** menu opens.
   5. A box lying across a frame's border is dragged as the box.
   6. **Delete N boxes** removes them all, and the lines to a deleted marker come back as lines.
   7. **Auto-arrange** puts each sub-pipeline in its own band, with no tag over a marker.
   8. In Live, Shift-click acts as a plain click and the frame border doesn't grab.
