# Plan for #298: Only show active pipelines on the homepage

1. **Add the helpers.** New `src/renderer/pages/home/active.ts` with `ActiveRow`, `activeOnly(rows)`
   and `hiddenCounts(rows)` as in the spec, each with a one-line doc comment. No React imports.
   Check: `npm run typecheck`.

2. **Test the helpers.** New `test/pipeline-active-only.test.ts` (import with the `.js` extension:
   `../src/renderer/pages/home/active.js`): `activeOnly` keeps `inFlight > 0` in order and drops 0;
   `hiddenCounts` counts idle rows and idle rows with `errors > 0` (an active row with errors isn't
   counted; all active gives `{ hidden: 0, withProblems: 0 }`).
   Check: `npx vitest run test/pipeline-active-only.test.ts`.

3. **Add `activeOnly` to PipelineRows.** `src/renderer/pages/home/PipelineRows.tsx`:
   - signature `PipelineRows({ bulk = false, activeOnly: onlyActive = false }: { bulk?: boolean; activeOnly?: boolean } = {})`
     (rename the local to avoid shadowing the imported helper);
   - `const scoped = (rows.data ?? []).filter((r) => project.has(r.id));`
     `const list = onlyActive ? activeOnly(scoped) : scoped;`
     `const hide = onlyActive ? hiddenCounts(scoped) : { hidden: 0, withProblems: 0 };`
   - keep the "No pipelines yet. Make one." return, now on `!scoped.length`;
   - new return when `onlyActive && !list.length`: `<p className="dim" data-testid="ov-none-active">`
     "Nothing in flight right now. " + link button **All pipelines** (`nav.go("pipelines")`) + the
     problems span when `hide.withProblems > 0`;
   - `grouped`, `groups`, `toStop`, `toPause` keep using `list`;
   - after `</table>`, when `hide.hidden > 0`: `<p className="small dim ov-hidden" data-testid="ov-hidden">`
     "{hidden} more not active. " + **All pipelines** link, then " · " and
     `<span className="bad" data-testid="ov-hidden-problems">{K} with problems to fix</span>` when
     `withProblems > 0` (singular "problem" isn't needed: it counts pipelines; keep the wording);
   - rewrite the doc comment at the top: with `activeOnly` (Home) only pipelines with items in
     flight, the "nothing in flight" message and the "N more not active" line; with `bulk` the bar.
   Check: `npm run typecheck`; `npx vitest run test/pipeline-row-counts.test.ts test/pipeline-bulk.test.ts`
   (the bulk wiring test fails until step 4).

4. **Wire Home.** `src/renderer/pages/Overview.tsx`: heading `Pipelines` → `Active pipelines`,
   `<PipelineRows />` → `<PipelineRows activeOnly />`; update the doc comment ("then every pipeline
   with its Start/Stop" → "then the pipelines with work in flight").
   `test/pipeline-bulk.test.ts`: Overview expectation → `/<PipelineRows activeOnly \/>/`; add
   `expect(read("src/renderer/pages/Pipelines.tsx")).not.toContain("activeOnly")`.
   Add the source checks to `test/pipeline-active-only.test.ts` (strings listed in the spec).
   Check: `npx vitest run test/pipeline-bulk.test.ts test/pipeline-active-only.test.ts`.

5. **Update the guide.** `docs/USER-GUIDE.md`, as listed in `design.md`: glossary row for
   **Pipeline**, the `## Home` **Pipelines** bullet, the `## Pipelines` opening sentence, the
   `ns run --only` paragraph ("held pipelines on Home"), and the
   Pause paragraph mentions of "its Home row" (still true for active rows; leave, but check the
   wording reads right).
   Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

6. **Check in the app.** `npm run dev`. With some pipelines idle and one running an item: Home shows
   **Active pipelines** with only that row and "N more not active. All pipelines"; the link opens
   Pipelines, which lists all with the bulk bar. When the item finishes, the row goes and Home
   shows "Nothing in flight right now. All pipelines". Give an idle pipeline an error: the
   "1 with problems to fix" note appears. Delete all pipelines (with a provider set): "No pipelines
   yet. Make one."

7. **Full checks.** `npm run typecheck` and `npm test`; commit.
