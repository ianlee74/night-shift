# Plan for #268: Show pipeline stat trends

1. **The trend rule.** Add `src/shared/trend.ts` with `trendOf` and the `TrendInfo` type (spec,
   "Behaviour"), and `test/trend.test.ts`.
   *Check:* `npx vitest run test/trend.test.ts`.

2. **Per-version figures.** Add `RunStore.versionTrend(pipeline)` to `src/core/runs.ts`, next to
   `overview()`. It uses the overview's cost and time formulas, leaves out test items, covers the
   current build and the newest earlier build with finished items, and makes no `compare()` call.
   Add `test/version-trend.test.ts`.
   *Check:* `npx vitest run test/version-trend.test.ts test/versions.test.ts`.

3. **Overview rows.** In `src/host/engine-commands.ts` `pipeline.overview`, add
   `trend: e.runs.versionTrend(p.id)` and mention it in the summary string. Extend
   `test/ui-commands.test.ts`. Add the trend to the overview row description in `docs/SPEC.md`
   (around line 1106), and add the breakdown `prev` figures to its Spend paragraph.
   *Check:* `npx vitest run test/ui-commands.test.ts`.

4. **Spend breakdown figures.** In `src/host/reports.ts`:
   - `usageSummary`: group the comparison range with the same key rule and add `prev` to each
     breakdown row when `compare` is set.
   - `apiUsage`: pull the grouping (with the outcome split) into one helper, run it on both ranges,
     and add `prev`.

   Update the `breakdown` types in `src/shared/ui.ts` (`prev?: {...} | null`). Extend
   `test/api-usage.test.ts` and add `test/usage-trend.test.ts`.
   *Check:* `npx vitest run test/api-usage.test.ts test/usage-trend.test.ts`.

5. **The `TrendArrow` component and styles.** Add `TrendArrow` to `src/renderer/components.tsx`
   (glyph, tone class, caller-built `title`/`aria-label`, `data-testid`) and the `.trend`, `.trend.good`, `.trend.bad` rules to
   `src/renderer/styles.css`.
   *Check:* `npm run typecheck`.

6. **Pipeline rows.** In `src/renderer/pages/home/PipelineRows.tsx`:
   - add `trend?` to `OverviewRow`;
   - render `TrendArrow` in the **Avg cost** and **Avg run time** cells with the tooltip text from
     design.md;
   - update both headers' `title`.

   *Check:* `npm run dev` with the dev data folder. A pipeline with two builds that have finished
   items shows a coloured arrow on Home and on Pipelines, with the right tooltip. A new pipeline
   shows none.

7. **Spend tiles and tables.**
   - `src/renderer/pages/spend/shared.tsx` `Stat`: use `trendOf`, colour by tone, and make equal
     non-zero values read "no change".
   - `Summary.tsx`: arrows on Cost, AI calls and Average, and dim "new".
   - `ApiUsage.tsx`: arrows on API calls, Failed and Average time, and dim "new".

   *Check:* in the app, on Spend → Summary and API usage, turn **Compare to previous** on and off.
   Arrows appear and disappear, the Cost tile is green when down, and the Tokens tile is never
   coloured.

8. **Docs.** Make the `docs/USER-GUIDE.md` edits listed in design.md (Home, Pipelines, Spend).
   *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

9. **Full check.** Run `npm run typecheck` and `npm test`, fix anything that fails, then commit.
