# Intent for #290: Make pipeline counts more visible

## Summary
On the pipelines list (Home and the Pipelines page), show the **In flight** and **Today** counts in
gray (dim) when they are 0 and in normal white text when above 0. Then you can see at a glance which
pipelines have had activity and which have been quiet.

## Type and rationale
Feature: a visual improvement to working UI. Nothing is broken. Today both counts always show in the
normal text colour, so a 0 looks the same as a 7.

## Problem or goal
Both pages use one component, `PipelineRows` (`src/renderer/pages/home/PipelineRows.tsx`). Its
**In flight** (`{r.inFlight}`) and **Today** (`{r.today}`) cells print the raw number with no
styling based on its value. **Needs you** already shows `<span className="dim">0</span>` for zero
and an amber (`warn-text`) link to Needs you above zero. The goal is to give In flight and Today the
same zero-is-dim treatment, so active rows stand out from quiet ones.

## Affected areas
- `src/renderer/pages/home/PipelineRows.tsx`: the In flight and Today cells.
- `src/renderer/pages/Overview.tsx` and `src/renderer/pages/Pipelines.tsx`: render `PipelineRows`,
  no change.
- `docs/USER-GUIDE.md`: the Home **Pipelines** bullet.
- A test for the cells.

## Acceptance
- With 0 in flight and 0 today, both numbers show in the dim gray used for Needs you's 0.
- A count of 1 or more shows in the normal (white) text colour.
- Home and Pipelines look the same (same component).
- Needs you keeps its current look: dim 0, amber clickable count.
- Numbers stay right-aligned and monospaced. The user guide is updated; typecheck and tests pass.

## Open questions and the answers used
No answers were posted on the issue, so these defaults apply:
- **Needs you above 0:** stays amber. It is a call to action, and the issue says Needs you
  "already does this".
- **Other places these counts appear** (the Live summary on the pipeline canvas,
  `LiveSummary.tsx`): out of scope. Only the two list pages change.
