# Intent for #302: Add ref level cost summary and runtime for work

## Summary

With **Group by ref** turned on, the Work page shows a heading row for each source reference: the
reference label, the full reference and "N items". Add a total **Run time** and a total **Cost** to
each heading, adding up the items in that group.

## Type and rationale

Feature. Grouping by ref (#280) and the per-item Run time and Cost columns already work. This adds a
new summary at the group level, so nothing is broken. Related: #204 (ref numbers), #280 (Work page
updates, Group by ref) and #200 (the paged work list).

## Problem or goal

One GitHub issue often produces several items across pipelines, such as the SDLC intent, spec and
build stages. Today the only way to see what an issue cost in time and AI spend is to add up the
rows by hand. The group heading should show both totals at a glance.

The per-item data is already in the renderer. `work.ledger` returns `costUsd`, `calls`, `runMs` and
`runningSince` for each item, and `ranFor()` combines finished and still-running time. The totals
are built from the same `extras` map.

## Affected areas

- `src/renderer/pages/Work.tsx`: the group heading row (`wk-group`), `LedgerExtra`, `ranFor`,
  `colSpan`
- `src/renderer/pages/work/totals.ts` and `types.ts`: a pure group-totals helper
- `src/renderer/pages/work/work.css`: group heading styles
- `docs/USER-GUIDE.md`: the Group by ref bullet
- Tests: a new unit test for the helper

## Acceptance

- Each group heading shows the summed run time and summed cost of its items. The run time keeps
  ticking while any item in the group is running, as the per-item cells do.
- Items with no AI calls or no run time add nothing. When the whole group has none, the cell is
  empty, as empty per-item cells are today.
- The totals sit in the Run time and Cost columns.
- When the engine doesn't have `work.ledger` (`hasExtra` false), the heading looks as it does today.
- The user guide is updated, and `npm run typecheck` and `npm test` pass.

## Open questions and their answers

Nobody answered the intent comment's open questions, so the assessment's suggested defaults apply:

1. **Which items are totalled?** Only the rows in the group as shown, which depend on the filter
   chips, search, Stage, Pipeline and paging. These are the same rows the "N items" count covers.
   The tooltips say so ("the items shown"). Totals over all history would need a new host query and
   are out of scope.
2. **Cells or text?** Cells. The heading is split so the totals sit under **Run time** and **Cost**.
   When `hasExtra` is false the heading stays one spanning cell, as today.
3. **CLI?** Out of scope. `ns work list --group-ref` shows no cost or run time today and stays as
   it is.
4. **AI calls?** Yes. The total AI call count goes in the Cost cell's tooltip, as on the per-item
   Cost cell.
