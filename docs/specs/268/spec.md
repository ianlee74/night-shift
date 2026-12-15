---
issue: 268
type: Feature
risk: medium
files_touched:
  - src/shared/trend.ts
  - src/core/runs.ts
  - src/host/engine-commands.ts
  - src/renderer/components.tsx
  - src/renderer/styles.css
  - src/renderer/pages/home/PipelineRows.tsx
  - src/renderer/pages/spend/shared.tsx
  - src/renderer/pages/spend/Summary.tsx
  - src/renderer/pages/spend/ApiUsage.tsx
  - src/host/reports.ts
  - src/shared/ui.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
  - test/trend.test.ts
  - test/version-trend.test.ts
  - test/ui-commands.test.ts
  - test/api-usage.test.ts
  - test/usage-trend.test.ts
---

# Spec for #268: Show pipeline stat trends

## Goal

Show whether a pipeline's latest version is cheaper and faster than the version before it, and
whether Spend figures went up or down against the previous range. Arrows are green when better and
red when worse.

## Scope

1. **Pipeline rows** (Home and Pipelines both draw `PipelineRows`): a ▲/▼ arrow after **Avg cost**
   and after **Avg run time** that compares the current version with the previous version.
2. **Spend → Summary and API usage tiles** (`Stat`): the existing ▲/▼ text turns green or red when
   the tile is lower-is-better.
3. **Spend → Summary and API usage Breakdown tables**: an arrow on chosen columns that compares each
   row with the same key in the comparison range, while **Compare to previous** is on.
4. One shared pure function (`trendOf`) that decides direction, percentage and tone, and one
   renderer component (`TrendArrow`) that draws it.
5. The user guide (Home, Pipelines, Spend) and `docs/SPEC.md`. Its overview paragraph (around line
   1106) lists the row's fields: add "and a trend arrow on each average (current version vs the
   previous one with finished items)". Its Spend paragraph gets the breakdown `prev` figures.

## Non-goals

- The averages shown in the cells don't change. Avg cost and Avg run time still cover the latest 200
  finished items of any version. See intent, question 1 (an assumed default).
- No arrows in `ns dashboard` (`src/cli/dashboard.ts`) and none on the Versions tab, which already
  compares versions side by side.
- No change to CSV export.
- No trend for breakdown rows that exist only in the previous range. They aren't listed now and
  stay unlisted.
- The Spend charts and the **AI calls** tab don't change.
- No owner-configurable threshold.

## Behaviour

### `trendOf` (new, `src/shared/trend.ts`)

```ts
export interface TrendInfo { dir: "up" | "down" | "flat"; pct: number | null; tone: "good" | "bad" | null }
export function trendOf(cur: number | null | undefined, prev: number | null | undefined,
  o?: { lowerIsBetter?: boolean; flatBelowPct?: number }): TrendInfo | null
```

The renderer component is `TrendArrow` (in `src/renderer/components.tsx`). Its props are
`{ cur, prev, lowerIsBetter?, flatBelowPct?, title: (t: TrendInfo) => string, testId? }`, and the
caller builds the tooltip sentence, because only the caller knows the format and what is being
compared.

**A previous value of zero is handled the same way everywhere:** `trendOf` gives `up` with
`pct: null`, and the tone follows `lowerIsBetter` (red for cost, time and Failed, uncoloured for
counts). Pipeline rows and breakdown cells draw ▲ with a tooltip that reads "Up from …". The tile
keeps its existing text "new", now coloured by the same tone. The breakdown's dim **new** is a
different thing: it means the key wasn't in the previous range at all (`prev: null`).

- If either value is missing or not finite, it returns `null` (draw nothing).
- If `prev === 0`, then `cur === 0` gives `flat` (pct 0), and `cur > 0` gives `up` with `pct: null`
  ("new": no percentage can be worked out).
- Otherwise `pct = (cur - prev) / |prev| * 100`. If `|pct| < (flatBelowPct ?? 0)` or `cur === prev`
  the result is `flat`. Otherwise it's `up` or `down`.
- `tone` is `null` unless `lowerIsBetter` is set. With it, `down` is `good` and `up` is `bad`
  (including "new"). `flat` is always `null`.

### Pipeline rows

**Data.** A new `RunStore.versionTrend(pipeline)` in `src/core/runs.ts` returns
`{ current: Side, previous: Side } | null`, where
`Side = { version, label, finished, avgUsd, avgMs }`.

- **Current:** the newest build in `graph_versions` (the same build as `versionInfo`).
- **Previous:** the newest build with `version < current.version` that has at least one finished
  (`done` or `failed`) non-test item (`origin_ref NOT LIKE 'test-%'`). Builds with none are skipped.
- An item counts under its `work.graph_version`, as it does in `compare()`.
- Each side's figures cover all of that build's finished non-test items. Cost and time per item use
  the **same formulas as `overview()`**. The selection is different: `overview()` takes the latest
  200 items of any version, test items included, while `versionTrend` takes one build's items with
  test items left out. The formulas are:
  - cost: `SUM(ai_calls.cost_usd)` by `work_id`;
  - time: step runs' `ended_at - started_at` added up, ended runs only, each item floored at 0.
- It returns `null` when:
  - there is no build;
  - there is only one build;
  - the current build has no finished non-test items;
  - no earlier build has any.
- Cost: at most three small queries per pipeline (current build, previous build id, one aggregate
  `GROUP BY graph_version` over the two builds). It must not call `compare()`.

`pipeline.overview` adds `trend: e.runs.versionTrend(p.id)` to each row, and its `summary` string
mentions it. `OverviewRow` in `PipelineRows.tsx` gains an optional `trend?` field (absent from older
engines means no arrow).

**Display.** In the **Avg cost** cell, after the money figure, comes
`<TrendArrow cur={trend.current.avgUsd} prev={trend.previous.avgUsd} lowerIsBetter flatBelowPct={1} title={…} />`.
The **Avg run time** cell works the same way with `avgMs`. There is no arrow when `trend` is null,
when `trendOf` is null or `flat`, or when the cell itself shows "–". The arrow is a glyph only (▲ or
▼). The percentage and both sides go in its `title` and `aria-label` (see design.md for exact text).
Green is `var(--ok)` and red is `var(--bad)`.

### Spend tiles (`Stat`)

- `Stat` drops `void lowerIsBetter` and uses `trendOf(cur, prev, { lowerIsBetter })`.
- The text stays as it is: "▲ 12% vs previous", "▼ 3.4% vs previous", "new" (prev 0, cur > 0), and
  "no change".
- The one fix: equal non-zero values now read "no change" instead of "▲ 0%".
- The delta line gets class `trend good` or `trend bad` when `tone` is set. That includes "new" on a
  lower-is-better tile (red), and a tiny change such as "▲ 0.0% vs previous". "no change" is never
  coloured.
- Lower-is-better tiles (callers already pass the flag, no change there):
  - Summary: Cost, Average per call, Median per call, Per completed item;
  - API usage: Failed, Average time, 90th percentile.
- Neutral tiles (Tokens, AI calls, API calls, Reads, Writes, Trigger checks) keep uncoloured arrows.

### Spend breakdowns

**Data** (`src/host/reports.ts`, types in `src/shared/ui.ts`).

When `compare` is set (`"previous"` or an explicit `{from, to}`), every breakdown row gains
`prev: {...} | null`. It is `null` when the key has no rows in the comparison range. When `compare`
is off, the field is absent.

- `usageSummary`: `prev: { cost, runs, avgCost } | null`. Rows are grouped with exactly the
  same key rule as the current range (the `by` column, "No project" / "(none)").
- `apiUsage`: `prev: { calls, failed, avgMs } | null`. Pull the grouping, including the
  **outcome split** of counted rows, into one helper used for both ranges, so the two sides are
  keyed the same way.

**Display.** Each listed cell gets `<TrendArrow … flatBelowPct={1} />` after its value, and a dim "new"
when `prev` is `null`.

| Table | Column | Tone |
|---|---|---|
| Summary breakdown (`usage-breakdown`) | **Cost** | lower is better |
| | **AI calls** | neutral |
| | **Average** | lower is better |
| API usage breakdown (`api-breakdown`) | **API calls** | neutral |
| | **Failed** | lower is better |
| | **Average time** | lower is better |

With **Compare to previous** off there are no arrows and no "new".

## Edge cases

- **First version** (one build): no arrow.
- **Brand-new build after an edit:** no arrow until one of its non-test items finishes, then it
  compares with the newest earlier build that has finished items.
- **Restore or version-raise:** this makes a new build, which is compared with the build before it
  like any other, even when the graph is identical.
- **Previous build had only test items or unfinished items:** it is skipped and the search goes
  further back.
- **Previous average is $0 or 0 ms and the current one is above zero:** ▲ red. The tooltip says "up
  from $0.00" (or "up from 0s") with no percentage. Both zero: no arrow.
- **Change under 1%** (rows and breakdowns): no arrow. In a tile, only exact equality reads "no
  change".
- **Cell shows "–"** (no finished items at all): no arrow.
- **Older engine** without `trend`, or a breakdown with no `prev`: no arrow and no error.
- **Breakdown by outcome** in API usage: "ok" and "failed" rows compare with the same split rows of
  the previous range.
- **Project chosen in the side menu:** Spend already filters both ranges by project. Pipeline rows
  are per pipeline, so they aren't affected.
- **Cost unknown:** calls without a cost are left out of cost and average on both sides, as now.

## Tests

- `test/trend.test.ts` (new) covers `trendOf`:
  - missing or NaN values give null;
  - prev 0 and cur 0 give flat;
  - prev 0 and cur > 0 give up with pct null;
  - up and down with the right pct;
  - `flatBelowPct` 1: 0.5% gives flat, 1.5% gives up;
  - equal non-zero values give flat;
  - tone: null without `lowerIsBetter`, good or bad with it, null when flat.
- `test/version-trend.test.ts` (new, in the style of `test/versions.test.ts`) covers
  `RunStore.versionTrend`:
  - null with no build and with one build;
  - two builds with finished items give the right averages and labels;
  - test items are left out;
  - a previous build with no finished non-test items is skipped for an older one;
  - a current build with no finished items gives null;
  - running, needs-you and cancelled items are left out;
  - with a single build, fewer than 200 items and no test items, the cost and time per item match
    `overview()`.
- `test/ui-commands.test.ts`: `pipeline.overview` rows carry `trend` (null for a fresh pipeline,
  filled after two builds with finished items).
- `test/api-usage.test.ts`:
  - with `compare: "previous"`, breakdown rows carry `prev`;
  - a key absent in the previous range gives `prev: null`;
  - `by: "outcome"` splits the previous range the same way;
  - with `compare` off there is no `prev` field.
- `test/usage-trend.test.ts` (new) covers `usageSummary` breakdown `prev`: by pipeline and by model,
  absent key, explicit compare range, and none when compare is off.
- `test/user-guide.test.ts` and `test/doc-links.test.ts` stay green.
- `npm run typecheck` and `npm test` pass.

There are no renderer component tests in this repo (vitest runs in node). The display logic is in
`trendOf`, which is tested. The components are checked by hand: see plan.md.

## Risks

- **Overview cost:** `pipeline.overview` runs every 30 s and on every `work.changed`, once per
  pipeline. The new queries must stay small: two builds only, no `compare()`. Check the query plan
  on a large dev database, and use the existing `work` indexes.
- **Arrow vs cell mismatch:** the cell is "latest 200, any version" and the arrow is "this version
  vs the last". They can disagree (e.g. the cell went up because older cheap items aged out, while
  the arrow says down). The cell also counts test items and the arrow doesn't. The tooltip states
  both per-version figures to make that clear. If the owner
  prefers the cell to show the current version only, that is a small follow-up.
- **Small samples:** one finished item can swing the arrow. The item counts in the tooltip mitigate
  this, and there is no minimum (an assumed default).
- **Colour only:** every arrow has a direction glyph, a `title` and an `aria-label`, so it doesn't
  rely on colour.
- **Unconfirmed defaults:** intent.md lists the answers to the open questions as assumptions. A
  different answer changes `versionTrend` or the chosen columns, but not the structure.
