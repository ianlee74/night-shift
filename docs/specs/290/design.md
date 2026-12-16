# Design for #290: Make pipeline counts more visible

## Screens
One table, drawn by `PipelineRows`, on two screens:
- **Home**: the **Pipelines** section.
- **Pipelines**: the list of pipelines (before one is opened).

Both change the same way. Column headers stay the same: **Pipeline**, **Last hour**, **In flight**,
**Needs you**, **Today**, **Avg cost**, **Avg run time**.

## States per cell
| Column | 0 | 1 or more |
|---|---|---|
| **In flight** | `0` in dim gray (the `.dim` colour) | the number in normal (white) text |
| **Today** | `0` in dim gray | the number in normal (white) text |
| **Needs you** (unchanged) | `0` in dim gray | the number in amber, a link to Needs you for this pipeline |
| **Avg cost** / **Avg run time** (unchanged) | `–` in dim gray with no finished items | the value in normal text, plus the trend arrow |

Numbers stay right-aligned and monospaced. No tooltip is added. A quiet pipeline's row reads
`0  0  0` all in gray; an active one shows its non-zero numbers in white, so it stands out.

Example rows:
```
Pipeline        Last hour   In flight  Needs you  Today  Avg cost  Avg run time
● Fix bugs      ─|──•───        2          1        7    $0.42     3m        (2, 7 white; 1 amber)
● Triage        ────────        0          0        0      –        –        (all gray)
```

## docs/USER-GUIDE.md
In the Home **Pipelines** bullet (around line 262), change

> **In flight**, **Needs you**, **Today** (today's runs), **Avg cost** …

to

> **In flight**, **Needs you**, **Today** (today's runs; a count of 0 in these three shows grayed
> out, so pipelines with activity stand out), **Avg cost** …

Nothing else in the guide changes. The Live summary section (canvas) is not affected.
