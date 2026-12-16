---
issue: 290
type: Feature
risk: low
files_touched:
  - src/renderer/pages/home/Count.tsx
  - src/renderer/pages/home/PipelineRows.tsx
  - test/pipeline-row-counts.test.ts
  - docs/USER-GUIDE.md
---

# Spec for #290: Make pipeline counts more visible

## Goal
In the pipelines table on Home and on the Pipelines page, a 0 in **In flight** or **Today** shows
in dim gray and a count of 1 or more shows in the normal text colour. Active pipelines then stand
out from quiet ones at a glance.

## Scope
- The **In flight** and **Today** cells of `PipelineRows` (`src/renderer/pages/home/PipelineRows.tsx`).
  This one component draws the table on both Home (`Overview.tsx`) and Pipelines (`Pipelines.tsx`),
  so both pages change together.
- A small presentational component, `Count`, in a new file `src/renderer/pages/home/Count.tsx`. It
  renders `<span className="dim">0</span>` for 0 and the bare number otherwise. It lives in its own
  file, with no hooks or imports from `../../lib`, so a test can render it with
  `renderToStaticMarkup` without mocking the app's IPC hooks.
- The Home **Pipelines** bullet in `docs/USER-GUIDE.md`.

## Non-goals
- **Needs you** does not change: dim `0`, amber (`warn-text`) clickable count above 0.
- **Avg cost** and **Avg run time** do not change. They already show a dim `–` with no finished items.
- The Live summary on the pipeline canvas (`LiveSummary.tsx`) and any other count elsewhere.
- No new CSS. The existing global `.dim` class is the gray Needs you uses for its 0.
- No change to the data (`pipeline.overview`) or to the column headers.

## Behaviour
| Cell | Value 0 | Value ≥ 1 |
|---|---|---|
| In flight | `<span class="dim">0</span>` (gray) | the number, normal text colour |
| Today | `<span class="dim">0</span>` (gray) | the number, normal text colour |
| Needs you (unchanged) | `<span class="dim">0</span>` (gray) | amber link to Needs you, filtered to the pipeline |

- The `<td>` keeps `className="num mono"`, so numbers stay right-aligned and monospaced.
- The cell gains a test id for checking: `ov-inflight-${id}` and `ov-today-${id}`. This follows the
  existing `ov-cost-${id}` / `ov-runtime-${id}` pattern.
- Clicking either cell still opens the row's canvas. Nothing in these cells is clickable on its own.
- The colour updates live with the row's data (the existing `useCall` refresh), with no extra state.

## Edge cases
- A negative or non-finite value is not expected. `Count` treats only exactly `0` as dim and prints
  anything else as it is, so a bad value is still visible, not hidden as gray.
- Large numbers (e.g. 1234) print as before, with no formatting change.
- Older engines always send `inFlight` and `today` (they are required fields of `OverviewRow`), so
  there is no undefined case to handle.
- The **Pause** drain label (`drainLabel(r.inFlight, r.needsYou)`) reads the raw numbers and is
  unaffected.

## Tests that prove it
New `test/pipeline-row-counts.test.ts`, in the style of `test/work-pipeline-name.test.ts`
(`renderToStaticMarkup` + `createElement`):
- `Count` with `n: 0` renders exactly `<span class="dim">0</span>`.
- `Count` with `n: 1` renders `1`, with no `dim` class.
- `Count` with `n: 42` renders `42`, with no `dim` class.
- Source check: `PipelineRows.tsx` uses `<Count n={r.inFlight} />` and `<Count n={r.today} />`, and
  no longer contains the bare `{r.inFlight}</td>` / `{r.today}</td>`. This guards against the cells
  being rewired back to raw numbers, since `PipelineRows` itself needs app hooks to render.

Existing tests: none check these cells (searched `test/` for `overview-rows`, `PipelineRows` and
`ov-` test ids). `test/user-guide.test.ts` and `test/doc-links.test.ts` must still pass after the
guide edit.

`npm run typecheck` and `npm test` pass.

## Risks
- **Low.** A two-cell visual change in one shared component, using a class that already exists.
- The gray must still be readable in both themes. `.dim` is already used for the Needs you 0 in the
  same table, so contrast matches what users already see.
- The source-text test is brittle if someone reformats the JSX. That is acceptable: it fails loudly
  and is a one-line fix.
