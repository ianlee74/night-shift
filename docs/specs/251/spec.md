---
issue: 251
type: Feature
risk: low
files_touched:
  - src/shared/pipeline-order.ts
  - src/host/engine-commands.ts
  - src/renderer/pages/home/PipelineRows.tsx
  - test/pipeline-order.test.ts
  - test/projects-engine.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #251: Pipeline list sorting

## Goal

The pipeline list on Home and on the Pipelines page shows pipelines A→Z by name. Today it shows
them in id order, because `pipeline.overview` reads `store.listConfig("pipeline")` (`ORDER BY id`)
and `PipelineRows` keeps that order.

## Scope

- One shared comparator for pipeline rows by name, in a new `src/shared/pipeline-order.ts`, so the
  host and the renderer sort the same way.
- `pipeline.overview` (`src/host/engine-commands.ts`) returns its rows sorted with it. That also
  puts `ns pipeline list` and the `ns run` summary and status table in name order, with no change
  to `src/cli`.
- `PipelineRows` (`src/renderer/pages/home/PipelineRows.tsx`) sorts its filtered list with the same
  comparator, so the page is in name order even against an older host.
- `docs/USER-GUIDE.md` and `docs/SPEC.md` say the rows are in name order.

## Non-goals

- No change to `store.listConfig` or its `ORDER BY id`; other callers use it.
- No sort control, column headers that sort, or saved sort choice.
- No grouping by project when no project is selected.
- No promotion of running, paused or needs-you pipelines.
- Other lists of pipelines (Work's pipeline filter, New pipeline's "copy from" list, Reports,
  the side menu) are not changed.

## Behaviour

`byPipelineName(a, b)` takes two objects with `id: string` and `name?: string`:

1. The key is `name` trimmed; when that is empty or missing, the key is `id`.
2. Keys compare with `a.localeCompare(b, undefined, { sensitivity: "base", numeric: true })`:
   case and accents are ignored, and numbers compare as numbers ("Step 2" before "Step 10").
3. When the keys compare equal, the rows compare by `id` with a plain string compare
   (`a.id < b.id ? -1 : a.id > b.id ? 1 : 0`). Ids are unique, so the order is total and the same
   on every refresh.

`pipeline.overview` maps the configs to rows as now, then returns `rows.sort(byPipelineName)`. The
row fields don't change.

`PipelineRows` builds its list as
`(rows.data ?? []).filter((r) => project.has(r.id)).sort(byPipelineName)`. `filter` returns a new
array, so `rows.data` isn't mutated. The empty state ("No pipelines yet. Make one.") is unchanged.

The order depends only on name and id, so it stays put across the 30-second refresh and live
updates, and doesn't change when a pipeline starts, stops, pauses or resumes. Renaming a pipeline
fires `config.changed`; the list reloads and the row moves to its new place.

## Edge cases

- Names that differ only in case ("alpha", "Alpha"): equal keys; id order decides.
- Same name, different ids: id order decides.
- Missing or blank name: sorts by its id among the names.
- Leading or trailing spaces in a name: ignored for the sort (the row still shows the name as is).
- Accented names ("Écho"): sort with "Echo" under base sensitivity.
- Numbers in names: natural order ("Step 2" before "Step 10").
- A project selected: only its pipelines show, sorted among themselves.
- No pipelines: the empty state as now.
- `ns run <ids>` keeps its filter by the given ids; the rows that remain are in name order.

## Tests

- `test/pipeline-order.test.ts` (new): unit tests for `byPipelineName`:
  - sorts "beta", "Alpha", "gamma" to Alpha, beta, gamma (case ignored);
  - "Step 10" after "Step 2";
  - equal names (and names equal ignoring case) fall back to id order, both ways round;
  - a blank or missing name sorts by its id;
  - sorting a shuffled list twice gives the same order (stable, total).
- `test/projects-engine.test.ts` (added case), or the closest existing engine test that already
  calls `pipeline.overview`: save pipelines whose id order differs from their name order (for
  example ids `a-zed` named "Zed" and `z-apple` named "apple"), call `pipeline.overview`, and check
  the ids come back in name order. Then rename one and check it moves.
- No renderer component test exists for `PipelineRows` (vitest runs `test/**/*.test.ts` without a
  DOM); the page uses the same comparator, which the unit test covers.
- `npm run typecheck` and `npm test` pass, including `test/user-guide.test.ts` and
  `test/doc-links.test.ts`.

## Risks

- Low. Callers of `pipeline.overview` that relied on id order: `test/cli-run.test.ts` stubs the
  command and isn't affected; `e2e/graph-smoke.mjs` and `test/e2e-ask-the-bot.test.ts` take
  `[row]` from a single-pipeline setup. Any test that asserts the overview's order by id must be
  updated to name order. Check with a search for `pipeline.overview` before finishing.
- `localeCompare` with the default locale can differ slightly between machines for non-ASCII
  names; host and page run on the same machine, so they agree. Tests use ASCII names.
- `ns pipeline list` and the `ns run` summary and status table change from id order to name order.
  This is intended; scripts that parse that output by position would see a new order.
