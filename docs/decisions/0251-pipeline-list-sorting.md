# 0251: Pipeline list sorting

Issue #251. Home and the Pipelines page list pipelines A→Z by name instead of by id.

## What was built

- `byPipelineName` in `src/shared/pipeline-order.ts`: key is the trimmed name, or the id when the name is blank or missing; keys compare with `localeCompare(…, { sensitivity: "base", numeric: true })` (case and accents ignored, "Step 2" before "Step 10"); equal keys fall back to a plain id compare, so the order is total.
- `pipeline.overview` (`src/host/engine-commands.ts`) returns its rows sorted with it, which also puts `ns pipeline list` and the `ns run` tables in name order.
- `PipelineRows.tsx` sorts its project-filtered list with the same comparator.
- `docs/USER-GUIDE.md` (Home and Pipelines) and `docs/SPEC.md` say the rows are in name order.
- Tests: `test/pipeline-order.test.ts` and an overview/rename case in `test/projects-engine.test.ts`.

## Decisions and alternatives

- **Sort in both host and page.** The host sort gives the CLI the same order; the page sort keeps the order right against an older host. Sorting only in the page was turned down because the CLI would stay in id order.
- **Leave `store.listConfig` at `ORDER BY id`.** Other callers use it; changing it was turned down as wider than the issue.
- **One shared comparator** in `src/shared` so host and page can't disagree.
- **No project grouping** when no project is selected: one A→Z list, each row keeps its project tag.
- **Purely alphabetical; no running or needs-you first.** Rows don't jump on start, stop, pause or new work.
- **No sort control** or sortable column headers; other pipeline lists (Work filter, "copy from", Reports, side menu) were left alone.
- **Id tie-break** so equal names (ignoring case) sort the same on every refresh.

The open questions on the issue had no answers; the choices above are the assessment's defaults. The build session couldn't run typecheck or tests; they must pass before merge.
