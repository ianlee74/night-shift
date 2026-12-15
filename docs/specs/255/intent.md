# Intent for #255: Multi-select and pipeline, sub-pipeline rearranging

This is the intent comment on the issue. Its open questions were not answered on the issue, so the
answers below are **assumptions** made by the spec writer. They are not decisions by the owner.
Any of them can be overturned in review of this spec.

## Summary

Give the pipeline canvas better tools for rearranging:

- select several boxes and move them together, keeping their positions relative to each other;
- move a whole sub-pipeline by dragging its dashed frame;
- make **Auto-arrange** keep sub-pipelines apart from other flows, and never let a step box (or the
  output tags that stick out of it) overlap a sub-pipeline marker.

## Type and rationale

Feature. Multi-select and frame dragging are new ways of editing. The Auto-arrange spacing and
overlap problems are a defect in a layout that already works, but they are small next to the new
interactions.

## Problem

- **Multi-select:** `GraphCanvas` keeps one `drag` (`{id, dx, dy, ...}`) and `sel` holds one box.
  `onMove(id, x, y)` moves one box. There is no Shift/Ctrl-click and no rubber-band selection, so a
  group can't be moved while keeping its spacing.
- **Frame drag:** the dashed `gc-frame` is only drawn (the bounding box of the marker plus
  `subMembers`, padded 16px). It has `pointer-events: none`, so pressing its edge pans the canvas.
- **Auto-arrange:** `autoArrange` lays out every trigger, step and sub-pipeline marker as one
  layered graph. Markers start in column 0 with the triggers, packed with the same 30px `GAP`, and
  can be pulled right toward their first step. Sub-pipeline steps share columns with main-flow
  steps, so frames end up against or round other flows. Output tags start 8px right of a box and
  columns are only 80px apart, so a tag longer than about 72px covers whatever is in the next
  column, a marker included. `test/auto-arrange.test.ts` never puts markers, frames or tags into
  its overlap checks.

## Affected areas

- `src/renderer/pages/pipeline/GraphCanvas.tsx` (selection, drag, frames, `onMove`)
- `src/renderer/pages/Pipelines.tsx` (`sel` state, `onMove`, `onArrange`, inspector)
- `src/renderer/pages/pipeline/layout.ts` (`autoArrange`)
- `src/renderer/pages/pipeline/geometry.ts`, `types.ts`, `graph.css`
- `src/renderer/pages/pipeline/NewPipeline.tsx`, `diagram-model.ts` (also call `autoArrange`)
- `docs/USER-GUIDE.md` (Move, Auto-arrange, Sub-pipelines)

## Acceptance

- In Edit, you can select several boxes and move them in one drag, keeping their spacing. The move
  is one change to the draft.
- Dragging a sub-pipeline's frame border moves the marker and all its member steps together.
- After Auto-arrange, a sub-pipeline's frame overlaps no other box or frame and has clear space
  round it. No step, and no output tag, overlaps a marker.
- Layout tests cover non-overlap and spacing, markers, frames and tags included. The user guide is
  updated.

## Open questions and the assumptions taken

1. **How does multi-select work?** Assumed: both. **Shift-click** or **Ctrl-click** (**⌘-click**
   on a Mac) adds a box to the selection or takes it out. **Shift-drag** on empty canvas draws a
   selection rectangle. A plain drag on empty canvas still pans, as today.
   **Does Delete apply to all selected boxes?** Assumed: the **Delete** key keeps deleting only a
   selected line, as today (a single box isn't deleted by the key either). The inspector for a
   multi-selection has a **Delete N boxes** button.
2. **What does the inspector show for several boxes?** Assumed: a short summary, "N boxes
   selected", listing their names, with **Delete N boxes**.
3. **Does a step that both the main flow and a sub-pipeline reach move with the frame?** Assumed:
   no. A frame moves exactly the boxes it is drawn round (the marker plus `subMembers`), and
   `subMembers` already leaves out steps the main flow reaches.
4. **Does Auto-arrange give each sub-pipeline its own band?** Assumed: yes. The main flow is laid
   out first. Each sub-pipeline is laid out on its own and placed in a band below, starting at the
   left edge, with clear space between frames.
5. **What overlaps in the screenshot: a box, a frame or an output tag?** Still open. The screenshot
   can't be read from the issue text. The likely causes are a tag running into the next column and
   main-flow boxes inside a frame. Plan step 1 reproduces both with a failing test before anything
   is fixed.
