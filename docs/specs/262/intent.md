# Intent for #262: Improve the wire routing

Taken from the intent comment on the issue. No one has answered its open questions yet; the
**Assumptions** below are the spec's defaults, not decisions by the owner.

## Summary

Improve the routing of lines ("wires") on the pipeline canvas so that lines that don't need to
cross no longer do, while keeping them smooth curves wherever possible.

## Type

Feature. The router works as designed but has a known gap; this is a quality improvement, not a
regression.

## Problem

The owner's screenshot shows lines crossing where a better route exists. (The image couldn't be
downloaded while writing this spec, so the exact pipeline is unknown.) In `routeEdges`
(`src/renderer/pages/pipeline/geometry.ts`):

- A line that one cubic curve can draw without entering another box is accepted at once. Nothing
  checks whether it crosses other lines. Only lines that fall back to lanes (skipping columns, or
  looping back) score their options by crossings, and only against lines already drawn.
- Lines are routed in edge order, not in an order that suits the geometry. A lane picked early
  can't be changed when a later line would cross it.
- A lane line only tries the two nearest free heights on each side, so the free gap just past a
  box in the way is often never tried.
- Every line into a box ends at one point (`entryY`, level with the first output).

The goal is to minimise avoidable crossings and to prefer curves over lanes when both are clean.

## Affected areas

- `src/renderer/pages/pipeline/geometry.ts` (`routeEdges`, `crosses`, the curve shapes, header comment)
- Users of the router, with no code change expected: `GraphCanvas.tsx` (editor and Live),
  `diagram-model.ts` (Assistant and website diagrams), `test/fixtures/site-diagram-before.ts`
- `test/auto-arrange.test.ts`
- `docs/USER-GUIDE.md` ("The canvas"), `docs/PIPELINE-GRAPHS.md` (canvas paragraph)

## Acceptance hints (from the intent)

- A case like the screenshot draws with no crossing, or with fewer crossings.
- Lines stay curvy: a clean direct curve is still preferred over a lane.
- The existing crossing limits in `auto-arrange.test.ts` still pass. Add a regression test that
  counts crossings.
- Routing stays fast enough for live dragging.
- The guide's description of line routing is updated.

## Open questions (unanswered) and the spec's assumptions

1. *Which pipeline does the screenshot show?* Unanswered. Assumption: the spec targets the general
   avoidable cases (see spec.md) rather than one exact layout.
2. *May lines enter a box at different heights (spread entry points)?* Unanswered. Assumption:
   **no**. Every line still comes in level with the first output, which keeps the "chain of boxes
   in one straight row" rule. This is a non-goal and a possible follow-up.
3. *Should Auto-arrange also reorder boxes?* Unanswered. Assumption: **no**, only line routing
   changes. Auto-arrange already orders columns to cut crossings (`layout.ts`) and stays as it is.
4. *How lane-like may a line become to avoid a crossing?* Unanswered. Assumption: a line first
   tries other curve shapes. It takes a lane only when the lane crosses fewer lines, and only if the
   lane's extra rise and fall costs less than the crossing it saves (about 400px, the weight the
   router already gives a crossing).
