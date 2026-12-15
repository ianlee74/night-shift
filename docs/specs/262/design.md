# Design for #262: Improve the wire routing

No new screens, buttons, fields or labels. Only the paths of lines change, on the pipeline canvas
(Live and Edit) and on the Assistant's and the website's pipeline diagrams.

## How lines look

| Case | Before | After |
| --- | --- | --- |
| A line that misses every box and crosses nothing | One curve | The same curve, unchanged |
| A plain chain of boxes | A straight row | The same |
| A curve that would cross another line, where a gap past a box avoids it (e.g. the lower output to a far box passing over the line into a nearer, lower box) | A curve that crosses | Runs along the gap (under or over the nearer box) and doesn't cross |
| A line whose middle curve clips the corner of a box | A lane round the boxes | A curve that bends earlier or later and misses the box |
| Lanes picked in edge order that cross later lines | Can cross | Each line re-picks once all are placed; avoidable crossings go |
| Two lines from one box to two boxes in the same column, in swapped order | Two curves, one crossing | The same: the crossing can't be avoided without moving a box |

Lines still come into a box level with its first output.

## docs/USER-GUIDE.md

In "The canvas", replace:

> A line that would run through another box, or that loops back to an earlier step, goes round the
> boxes along a gap between them instead, taking the gap that crosses the fewest other lines.

with:

> Lines are drawn so they cross as few other lines as they can and stay curves where possible. A
> line that would run through another box first tries a curve that bends sooner or later. If no
> curve misses the boxes, or if every curve would cross another line that a short detour avoids,
> it goes round the boxes along a gap between them instead. A line that loops back to an earlier
> step always goes round. Lines from one box to two boxes stacked in the next column cross when the
> upper output goes to the lower box; swap the boxes (or use **Auto-arrange**) to uncross them.
