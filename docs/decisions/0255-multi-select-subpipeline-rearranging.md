# 0255: Multi-select and sub-pipeline rearranging (#255)

**What was built.** In Edit, Shift/Ctrl/⌘-click toggles a box in the selection, Shift-drag on empty canvas draws a selection rectangle (`gc-band`), and dragging any selected box moves the group with its spacing kept. Dragging a sub-pipeline's frame border (four 10px `gc-frame-edge` strips) selects it and moves its marker and member steps. The inspector shows "N boxes selected", their names and **Delete N boxes**. Auto-arrange lays out the main flow first, then each sub-pipeline in its own band below (frame at least `BAND_GAP = 48`px clear), and widens column gaps so output tags don't reach the next column. Pure helpers live in `selection.ts`; `frameOf`, `FRAME_PAD` and `tagsWidth` moved to `geometry.ts`. `NewPipeline` previews place sub-pipelines too.

**Decisions taken** (the intent's open questions were not answered by the owner; these are the spec writer's assumptions):
- Both Shift/Ctrl-click and a Shift-drag rectangle select. Plain drag and middle-drag still pan, so Shift-drag no longer pans. Live has no multi-select.
- `Sel` gains `{ kind: "boxes"; ids }` only for two or more boxes; one left collapses to its own kind, none to `null`. `Sel` is defined in `selection.ts` and re-exported from `GraphCanvas.tsx`, because importing the type from the React file broke the node typecheck.
- A move is one draft change: `onMove` became `onMoveMany`, applied with a single `update`, because several `update` calls in one pointer-up keep only the last.
- `moveBy` snaps only the grabbed box to the 10px grid and moves the rest by the same delta, since auto-arranged `y` values are off-grid and spacing must be kept exactly.
- A frame moves exactly what it is drawn round (marker plus `subMembers`); a step the main flow also reaches stays put. A step shared by two sub-pipelines goes in the first one's band.
- The Delete key still deletes only a line; boxes go through the inspector button.
- Tag width is an estimate (`tagsWidth`) with a `+24` margin, so layout stays a pure function the Assistant's and the site's diagrams (`diagram-model.ts`) can reuse.
- Pipelines without sub-pipelines lay out exactly as before, pinned by `test/fixtures/auto-arrange-before.json`. The frame keeps its 34px title padding on top.

**Alternatives turned down:**
- Measuring tags in the DOM: would make layout impure and break the shared diagrams.
- Laying markers out with the main flow (the old way): it caused frames round main-flow boxes and tags over markers.
- Making the whole frame grab the pointer: the inside of a frame must still pan.
- Keyboard group moves, align/distribute, copy/paste and an undo stack: out of scope; **Discard** undoes.

**Not done:** the plan's hand check in `npm run dev`, so pointer layering of the frame strips is untested. Tests were written in one go, with no separate failing-test commit.
