# 0268: Show pipeline stat trends (#268)

**What was built.** Green/red ▲/▼ trend arrows. `src/shared/trend.ts` `trendOf(cur, prev, {lowerIsBetter, flatBelowPct})` decides direction, percentage and tone; `TrendArrow` (`src/renderer/components.tsx`, `.trend`/`.good`/`.bad` styles) draws a glyph with the sentence in `title`/`aria-label`. `RunStore.versionTrend(pipeline)` (`src/core/runs.ts`) gives average cost and run time per finished non-test item on the current build and on the newest earlier build with finished items, in at most three small queries and without calling `compare()`; `pipeline.overview` returns it as `trend`. `PipelineRows` (Home and Pipelines) puts arrows after **Avg cost** and **Avg run time**. On Spend, `Stat` tiles now colour their delta by `lowerIsBetter`, and equal non-zero values read "no change" instead of "▲ 0%". `usageSummary` and `apiUsage` (`src/host/reports.ts`) add `prev` to each breakdown row while compare is on, grouping both ranges the same way (API usage shares one helper, outcome split included). Arrows go on Summary **Cost**, **AI calls**, **Average** and API usage **API calls**, **Failed**, **Average time**, with a dim **new** for keys missing from the previous range. Docs: USER-GUIDE (Home, Pipelines, Spend), SPEC. Tests: `trend`, `version-trend` (with the overview `trend` case), `usage-trend`, and new `api-usage` cases.

**Decisions taken** (the owner left the intent's open questions unanswered, so these are the assumed defaults):
- The cell figure is unchanged (latest 200 finished items of any version). Only the arrow compares versions, and its tooltip gives both versions' averages and item counts so a mismatch can be explained.
- "Previous version" is the newest earlier build with at least one finished (done/failed) non-test item. The current build needs one too. There is no minimum sample.
- Changes under 1% show no arrow on rows and breakdowns. Tiles read "no change" only on exact equality.
- Spend compares with the previous (or explicit) range only while **Compare to previous** is on. Costs, times and Failed are lower-is-better. Counts get uncoloured arrows.
- A previous value of 0 gives ▲ with no percentage ("Up from …"), coloured by tone.

**Alternatives turned down:**
- Showing the current version's average in the cell: it changes an existing figure. Left as a small follow-up if the owner prefers it.
- Reusing `compare()` for the overview: too heavy, since it runs every 30 s per pipeline.
- Arrows in `ns dashboard`, the Versions tab (which already compares side by side), CSV export or the Spend charts: out of scope.
- An owner-configurable threshold, and trends for rows that exist only in the previous range.

**Notes:** the build session couldn't run `npm ci`, so `npm run typecheck`, `npm test` and the new tests were **not run**. `catalog.md` wasn't regenerated and the UI wasn't checked by hand. The overview trend test is in `version-trend.test.ts` because `ui-commands.test.ts` only checks command names. The tile delta uses class `delta trend good|bad`, with an override that keeps its size and margin.
