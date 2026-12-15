# Intent for #268: Show pipeline stat trends

Source: the `<!-- sdlc:intent -->` comment on ianlee74/night-shift#268. The owner hasn't answered
its open questions yet. The answers below are **assumed defaults** taken from the assessment, and
review can overturn any of them.

## Summary

On Home and Pipelines, add green/red up/down trend arrows to each pipeline's **Avg cost** and
**Avg run time** that compare the current version with the previous version. A first version shows
no arrow. Add the same kind of arrows on the Spend page wherever they fit.

## Type and rationale

Feature. The averages already work. This adds a comparison so you can see at a glance whether a new
version made a pipeline cheaper or faster.

## Problem

- Home (`Overview.tsx`) and Pipelines (`Pipelines.tsx`) both draw the shared `PipelineRows` table.
  Its `avgUsd`/`avgMs` come from `RunStore.overview()`, which averages the last 200 finished items
  **across all versions** and has no idea of a previous version. `pipeline.overview` already adds
  `version: versionInfo(p.id)` to each row.
- `RunStore.compare()` already works out per-version averages for the Versions tab.
- Spend: `Stat` (`spend/shared.tsx`) already shows ▲/▼ % against the previous range when
  **Compare to previous** is on. It ignores `lowerIsBetter` (`void lowerIsBetter`), so the arrows
  are never green or red. The breakdown tables (Summary and API usage) have no trend.

## Affected areas

- `src/core/runs.ts` (`overview`, `compare`)
- `src/host/engine-commands.ts` (`pipeline.overview`)
- `src/renderer/pages/home/PipelineRows.tsx`
- `src/renderer/pages/spend/shared.tsx` (`Stat`), `Summary.tsx`, `ApiUsage.tsx`
- `src/host/reports.ts`, `src/shared/ui.ts` (breakdown and compare shapes)
- `src/cli/dashboard.ts`: optional in the intent. The spec leaves it out (a non-goal).
- styles (green/red trend classes)
- `docs/USER-GUIDE.md` (Home, Pipelines and Spend sections)

## Acceptance

- Pipeline rows show ▲/▼ next to Avg cost and Avg run time: green when lower (better), red when
  higher. Nothing shows when there is no previous version, or no finished items in it.
- The tooltip says what is compared (e.g. "vs 1.2.16").
- Spend summary tiles colour their existing arrows using `lowerIsBetter`. Breakdown rows show a
  trend against the previous range when Compare to previous is on.
- Test items are left out, as they are in `compare()`.
- The user guide is updated with the exact labels.

## Open questions and the assumed answers (not yet confirmed by the owner)

1. **Should the shown average stay "last 200 finished items, any version"?** *Assumed:* yes, the
   figure in the cell doesn't change. Only the arrow is new. The arrow's tooltip gives both
   per-version averages it compares, so the reader can see that they differ from the cell.
2. **What is the previous version?** *Assumed:* the newest build older than the current one that
   has at least one finished (done or failed) non-test item. The current version is the newest
   build, and it also needs at least one finished non-test item, or there is no arrow. There is no
   minimum item count. The tooltip shows how many items each side covers.
3. **Should tiny changes show as flat?** *Assumed:* yes. A change smaller than 1% shows no arrow on
   pipeline rows and in Spend breakdowns. The tile's text reads "no change" only when the values
   are exactly equal, and otherwise keeps its percentage.
4. **What does Spend compare with, and which columns get arrows?** *Assumed:* the previous time range
   (or the explicit range), as `Stat` does now, and only while **Compare to previous** is on.
   Breakdown arrows go on Summary: **Cost**, **AI calls**, **Average**, and on API usage:
   **API calls**, **Failed**, **Average time**.
5. **How are neutral counts coloured?** *Assumed:* they aren't. Tokens, AI calls, API calls, Reads,
   Writes and Trigger checks show the arrow with no colour. Cost, averages, per-item cost, Failed and
   times are lower-is-better: green when down, red when up.
