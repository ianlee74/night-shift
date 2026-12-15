# Intent for #276: Pipeline steps turned off look bad

Taken from the intent comment on the issue. No one answered its open questions, so the defaults
chosen for this spec are listed at the end.

## Summary

Make turned-off steps in the pipeline designer easy to read and clearly marked as off. Also draw a
read-only bypass line that shows how items now flow past an off step.

## Type and rationale

Feature. It improves an existing visual (the off indicator) and adds a new one (a virtual bypass
line). Part of it is a small layout bug: the **off** tag crowds the step title.

## Problem

To reproduce: in the designer, open a step's inspector and set **Turn off this step**. The box is
dimmed and blurred, and an **off** tag appears in its head. The tag overlays or pushes against the
title, so you can't tell which step it is.

Cause: `.gc-offtag` sits inside `.gc-head`, which is a fixed 30px `flex-direction: column` with
`overflow: hidden`. The tag becomes an extra row between `.gc-title` and `.gc-sub`. The whole box
also gets `blur(1.2px) grayscale(0.6)`, which makes the head text hard to read.

## Goals

1. Keep the blurred, dimmed look, but use a clearer off indicator that doesn't cover the title. The
   title must stay legible.
2. Nice to have: dim and blur the lines into and out of an off step, and draw a virtual line that
   bypasses it. Users can't select, edit or delete this line. It applies only when items actually
   skip the step (`skips`: exactly one output of its own). A step with more outputs makes items wait
   in Needs you, so there is no single bypass.

## Acceptance hints

- A turned-off step's title and sub-line stay readable. The off indicator no longer overlaps or
  squeezes them.
- The off state is still obvious at a glance (the blur and dimming stay), and its tooltip says
  whether items skip the step or wait.
- Bypass: lines to and from an off skip step look dimmed and blurred. A separate non-interactive
  line joins each incoming source to where the step's output leads. The line isn't saved to the
  pipeline file and can't be selected or edited. It isn't drawn for off steps where items wait in
  Needs you.
- The user guide describes the new look.
- Typecheck and tests pass.

## Open questions and the defaults taken (no answers were posted)

- **Form of the indicator:** a solid **OFF** badge in the box's top-right corner, inside the box,
  drawn sharp and at full strength. The blur moves off the head: the head is dimmed and greyed but
  not blurred, and the outputs below it stay blurred. The title stops short of the badge instead of
  running under it.
- **Is the bypass in scope now?** Yes, as the second part of this issue. The plan builds the
  indicator first, so the bypass can be dropped to a follow-up without affecting it.
- **Live mode and counts:** the bypass shows in both Edit and Live. It carries no count. The real
  lines keep their counts, because items do still pass through the off step as a skipped run.
- **Chains, several incoming lines, sub-pipelines:** a bypass follows a chain of off skip steps to
  the first step that isn't one. One bypass is drawn per incoming line and per target. Inside
  sub-pipeline frames it works the same way. No bypass is drawn into a sub-pipeline's marker,
  because lines to markers are never drawn; the off step's output tag already shows where items go.
