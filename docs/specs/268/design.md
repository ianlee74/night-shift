# Design for #268: Show pipeline stat trends

## The trend arrow (shared)

`TrendArrow` in `src/renderer/components.tsx` draws one `<span className="trend …">` with the
following:

- **Glyph:** `▲` (up) or `▼` (down). Nothing is drawn for flat or no trend.
- **Colour:**
  - class `good` (green, `var(--ok)`) for down on a lower-is-better figure;
  - class `bad` (red, `var(--bad)`) for up on one;
  - no colour class for neutral figures.
- **Spacing:** a small left margin after the value. It sits in the same `num` cell, so the column
  stays right-aligned.
- **Accessibility:** `title` and `aria-label` hold the sentence below, and `role="img"`.
- **Test id:** `data-testid` comes from the caller.

CSS goes in `src/renderer/styles.css`:

```css
.trend { margin-left: 4px; font-size: 0.85em; }
.trend.good { color: var(--ok); }
.trend.bad { color: var(--bad); }
```

## Home and Pipelines: pipeline rows

The columns and headers stay the same: **Avg cost** and **Avg run time**. The only change is the
arrow after the value.

| State | Avg cost cell | Avg run time cell |
|---|---|---|
| No finished items | `–` | `–` |
| First version, or no earlier version with finished items, or current version has none yet | `$0.120` | `4m` |
| Cheaper / faster than the previous version (≥ 1%) | `$0.120 ▼` (green) | `4m ▼` (green) |
| Dearer / slower (≥ 1%) | `$0.150 ▲` (red) | `5m ▲` (red) |
| Within 1% | no arrow | no arrow |

(Money and times use the existing `money()` and `age()` formats.)

The tooltip (`title` and `aria-label`) uses the version labels as the Versions tab shows them
(`major.minor.build`, no "v"):

- Cost, down: `Down 20% vs 1.2.16: $0.120 a finished item on 1.2.17 (14 items), $0.150 on 1.2.16 (120 items)`
- Cost, up: `Up 25% vs 1.2.16: …` (same tail)
- Previous was zero: `Up from $0.0000 on 1.2.16: $0.040 a finished item on 1.2.17 (3 items)`
- Run time: the same sentences with `age()` times (`4m`, `45s`) instead of money.
- Test items are left out of both sides. The tooltip doesn't say so, but the guide does.

Test ids are `ov-cost-trend-<id>` and `ov-runtime-trend-<id>`.

The **Avg cost** header's title becomes "Average AI cost of a finished item (latest 200). The arrow
compares this version with the previous one." **Avg run time** gets the same second sentence.

## Spend → Summary and API usage: tiles

The tile layout stays the same. The delta line under the value:

- "▼ 12% vs previous" is green on a lower-is-better tile (Cost, Average per call, Median per call,
  Per completed item, Failed, Average time, 90th percentile).
- "▲ 12% vs previous" is red on those tiles.
- On Tokens, AI calls, API calls, Reads, Writes and Trigger checks the text is unchanged and
  uncoloured.
- "new" (the previous value was 0) is coloured like ▲: red on a lower-is-better tile, uncoloured
  otherwise. "no change" is never coloured. Equal non-zero values now read "no change" (before:
  "▲ 0%").
- With **Compare to previous** off there is no delta line, as now.

## Spend → Breakdown tables

With **Compare to previous** on, these columns show an arrow after their value:

- Summary **Breakdown**: **Cost** (green/red), **AI calls** (uncoloured), **Average** (green/red).
- API usage **Breakdown**: **API calls** (uncoloured), **Failed** (green/red), **Average time**
  (green/red).

The tooltip reads `Up 30% vs previous range ($1.20 → $1.56)`, or the same with the column's own
format. When the previous value was 0 (e.g. **Failed** going from 0 to 3), the cell shows ▲ (red
on a lower-is-better column) with the tooltip `Up from 0 in the previous range`. A row whose key
wasn't in the previous range shows a dim `new` (title: "Not in the previous
range") after the value instead of an arrow. Changes under 1% show nothing. With **Compare to
previous** off, no arrows and no `new`. Column headers don't change.

## Changes to docs/USER-GUIDE.md

1. **Home → Pipelines bullet** (around line 230). After "Both averages cover its latest 200 finished
   items." add:
   "An arrow after each average compares the current version with the previous one (the newest
   earlier version with finished items; test items are left out): ▼ green when it got cheaper or
   faster, ▲ red when it got dearer or slower. Hover it for both versions' averages and item counts.
   There is no arrow on a first version, before the current version has finished an item, or when
   the change is under 1%."
2. **Pipelines** (line 420). Add "**Avg cost** and **Avg run time** with their trend arrows" to the
   list of what the rows share with Home.
3. **Spend → Summary bullet.** Add: "With **Compare to previous** on, each tile shows ▲/▼ and the
   change against the previous range. Cost, average, median and per-item tiles are green when down
   and red when up, and counts are uncoloured. The **Breakdown** shows arrows on **Cost**,
   **AI calls** and **Average**, and **new** for a row that wasn't in the previous range."
4. **Spend → API usage bullet.** Add: "With **Compare to previous** on, **Failed**, **Average time**
   and **90th percentile** tiles are green when down and red when up. The **Breakdown** shows
   arrows on **API calls**, **Failed** and **Average time**, and **new** for a row that wasn't in
   the previous range."
5. **Glossary.** No new term.
