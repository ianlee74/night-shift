# Intent for #251: Pipeline list sorting

The open questions in the intent comment have no answers yet, so this intent uses the defaults the
assessment suggested. They are marked **(default)** below.

## Summary

Sort the pipeline list on the Home page and on the Pipelines page alphabetically by pipeline name
(the title shown in each row).

## Type and rationale

Feature. The list works, but its order isn't useful: rows come out in pipeline id order.

## Problem

Both pages draw the same component, `PipelineRows` (`src/renderer/pages/home/PipelineRows.tsx`).
It shows the rows of `pipeline.overview` in the order they arrive and only filters them by the
current project. `pipeline.overview` (`src/host/engine-commands.ts`) builds its rows from
`store.listConfig("pipeline")`, which runs `SELECT data FROM config WHERE kind = ? ORDER BY id`.
A pipeline whose id differs from its name (for example `sdlc-intent` named "Intent") lands in a
spot that looks random to the user.

## Goal

Rows ordered A→Z by `name` on both pages.

## Decisions on the open questions

1. **Where to sort (default):** in both places. `pipeline.overview` returns rows in name order, so
   `ns pipeline list` and the `ns run` summary and status are in name order too. `PipelineRows`
   sorts as well, so the page order doesn't depend on the host version. `store.listConfig` keeps
   `ORDER BY id`, because other callers use it.
2. **No project selected (default):** all pipelines sorted by name together. No grouping by
   project.
3. **Running or needs-you first? (default):** no. The order is purely alphabetical, so rows don't
   jump when a pipeline starts, stops, pauses or gets work that needs you.

## Acceptance

- Home and Pipelines list pipelines A→Z by name, case ignored, with a locale compare
  (`localeCompare`), within the selected project.
- The order stays the same across the 30-second refresh and live updates, and doesn't change when
  a pipeline starts, stops or pauses.
- A renamed pipeline moves to its new place.
- Two pipelines with the same name (ignoring case) fall back to id order.
- A pipeline with no name sorts by its id.
- The user guide states the order.
- A test covers the ordering.
