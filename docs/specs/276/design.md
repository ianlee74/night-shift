# Design for #276: Pipeline steps turned off look bad

All changes are on the pipeline canvas (Pipelines → a pipeline → canvas, in **Edit** and **Live**).
The inspector's **Turn off this step** toggle doesn't change.

## A step that is turned off

```
┌──────────────────────────────┐
│ Write the summa…       [OFF] │  ← head: dimmed and grey, not blurred
│ AI Work · text               │
├──────────────────────────────┤
│              ░░done░░      ○ │  ← outputs: dimmed and blurred, as before
└──────────────────────────────┘
```

- **Badge:** the text `OFF` (CSS uppercase of "Off") on a small solid chip in the box's top-right
  corner, inside the box, level with the title. It is always sharp.
  - Tooltip: `Turned off: items skip it` (one output of its own) or
    `Turned off: items wait for you here` (two or more).
- **Title** stops before the badge and ends in … if it's too long. The sub-line (`AI Work · text`)
  keeps its full width.
- **Outputs** (port labels, dots, sub-pipeline tags) stay dimmed and blurred, as the whole box was
  before.
- **Box** background is toned down. The border doesn't change, so a flagged (red) or busy step still
  shows it.

States:

| State | Head | Badge | Outputs |
| --- | --- | --- | --- |
| Off, not selected | dimmed, grey, sharp | sharp | dimmed, blurred |
| Off, selected | normal | sharp | normal |
| Off, Live, items waiting | dimmed, grey, sharp | sharp | dimmed, blurred; the pills above the box are normal |
| On | normal | none | normal |

## Lines around an off step

```
 [A] ─ ─ ─(dim)─ ─ ─▶ [ off ] ─ ─(dim)─ ─▶ [B]
   ·  ·  ·  ·  ·  ·  ·  ·  ·  ·  ·  ·  ·  ·▶      ← bypass: dotted green
```

- Real lines into and out of an off step are faint and slightly blurred. You can still click them
  in Edit to select, delete or rewire them, and a selected one is drawn normally. In Live they keep
  their counts.
- **Bypass line:** a dotted green line with its own arrowhead. It runs from each step or trigger
  that feeds an off step to wherever items go next. Off steps in a row are passed over to the first
  step that is on, or to a step that is turned off and waits. You can't click, select or delete it,
  it's never saved in the pipeline, and it carries no count in Live. It is drawn only for off steps
  that items skip, not for ones where items wait in Needs you. It is not drawn into a sub-pipeline:
  the off step's output tag already shows the sub-pipeline.
- When the step is turned back on, the bypass disappears and the lines return to normal. No real
  line moves.

## Changes to docs/USER-GUIDE.md

In **Turning a step off**, replace the second sentence ("The step is blurred and dimmed in the
designer, with an **off** tag.") with:

> On the canvas the step's outputs are blurred and dimmed and its header is greyed, with an **OFF**
> badge in its top-right corner. Hover over the badge to see whether items skip the step or wait for
> you there. Selecting the step shows it normally. Lines into and out of the step are faint but can
> still be selected and edited. When items skip the step, a dotted green **bypass** line shows where
> they go instead, from each step that leads to it to the step after it (past any other skipped
> steps). The bypass line is only a guide: you can't select or edit it, it isn't saved in the
> pipeline, and it has no count in Live.

If the bypass is cut (plan steps 4–7), leave out the last two sentences, which describe the bypass,
and "Lines into and out of the step are faint but can still be selected and edited."
