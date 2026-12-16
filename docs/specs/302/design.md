# Design for #302: group totals on the Work page

## Where

Open **Work**, then tick **Group by ref** in the tools row. The change is only in the group heading
rows of the ledger table.

## Screens and states

### Heading row with the ledger (`hasExtra` true)

The table columns, unchanged: **#**, **Ref**, **Title**, **Pipeline**, **Stage**, **Step**,
**Age**, **Run time**, **Cost**.

```
| #12  ianlee74/night-shift#302 · 3 items                    |  14m |  $1.84 |
|  40  #302  Intent …          sdlc-intent  Done   …     2h  |   2m |  $0.21 |
|  41  #302  Spec …            sdlc-spec    Done   …     1h  |   5m |  $0.63 |
|  44  #302  Build …           sdlc-build   Running …    3m  |   7m |  $1.00 |
```

- **Label cell:** spans #, Ref, Title, Pipeline, Stage, Step and Age. It has the same content as
  today: the ref label in mono, then dim "`full ref` · N items".
- **Run time cell:** under **Run time**, right-aligned, mono and bold (the heading style).
  - Text: the summed run time in the same format as the rows (`45s`, `14m`, `2h 5m`).
  - Empty when no member has any run time.
  - Tooltip: `Run time of the 3 items shown, added up`. With a step running:
    `Run time of the 3 items shown, added up · running now`. For one item: `… of the 1 item shown …`.
  - It keeps counting every second while a member is running.
- **Cost cell:** under **Cost**, right-aligned, mono and bold.
  - Text: the summed cost in the same format as the rows (`$1.84`, `$0.021`).
  - "—" when there are AI calls but no known cost.
  - Empty when there are no AI calls.
  - Tooltip: `12 AI calls across the items shown`. For one call: `1 AI call across the items shown`.
  - When some items have calls with no recorded cost, it adds `; 1 item without a known cost` or
    `; 2 items without a known cost`.
  - With no calls: `No AI calls`.
- Test ids: `work-group-${key}` (the row, unchanged), `work-group-runtime-${key}` and
  `work-group-cost-${key}`.

### Heading row without the ledger (`hasExtra` false)

There are no Step, Run time or Cost columns, so the heading is one cell spanning the 6 columns,
exactly as today.

### Group by ref off

There are no heading rows, so nothing changes.

## docs/USER-GUIDE.md

Replace the **Group by ref** bullet under "Finding work" with:

> - **Group by ref** puts each source reference's items together under a heading row, such as one
>   GitHub issue's items across several pipelines: oldest item first in a group, groups in the
>   order of their newest item. The heading shows the reference and how many items it has, and,
>   under **Run time** and **Cost**, those items' run time and cost added up. The run time keeps
>   counting while one of them runs, and hovering the cost shows how many AI calls it covers. The
>   totals cover the items shown, so filters and items not loaded yet leave some out. Search
>   `ref:1234` to load and total all of an issue's work. Items without a reference stay where they
>   are. It's remembered on this PC. `ns work list --group-ref` groups the same way, without the
>   totals.

Nothing else in the guide changes. The line at about 2155 ("Turn on **Group by ref** on the Work
page to see each issue's items together.") stays correct.
