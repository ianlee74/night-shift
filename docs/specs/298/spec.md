---
issue: 298
type: Feature
risk: low
files_touched:
  - src/renderer/pages/home/active.ts
  - src/renderer/pages/home/PipelineRows.tsx
  - src/renderer/pages/Overview.tsx
  - test/pipeline-active-only.test.ts
  - test/pipeline-bulk.test.ts
  - docs/USER-GUIDE.md
---

# Spec for #298: Only show active pipelines on the homepage

## Goal

Home's pipeline table lists only pipelines with work in flight (`inFlight > 0`), under the heading
**Active pipelines**, with a link to the Pipelines page for the full list. The Pipelines page is
unchanged.

## Scope

- A small pure module `src/renderer/pages/home/active.ts` with the filter and the footer counts,
  so they can be tested without app hooks (the same pattern as `bulk.ts`).
- `PipelineRows` gets an `activeOnly` prop (default `false`). With it:
  - the list is the project-scoped rows filtered to `inFlight > 0`, then grouped and sorted as now;
  - the empty state distinguishes "no pipelines at all" from "none active";
  - a footer line under the table counts the pipelines not shown and links to Pipelines.
- `Overview.tsx` renders `<PipelineRows activeOnly />` under the heading **Active pipelines**.
- `docs/USER-GUIDE.md` and the doc comments at the top of `PipelineRows.tsx` and `Overview.tsx`.
- Tests for the helpers and the wiring.

## Non-goals

- No engine, IPC or `pipeline.overview` change: `inFlight` already counts `running` and
  `needs_you` work (`src/core/runs.ts`).
- No lingering of finished rows, no setting to show all pipelines on Home.
- The Pipelines page (`<PipelineRows bulk />`) keeps listing every pipeline with all controls.
- First run, the scoped "No pipelines in <project> yet" state, totals, Needs attention, Running
  now and the spend line are unchanged.
- No change to `data-testid="overview-rows"` (the site demo recorder waits for it).

## Behaviour

### Helpers (`active.ts`)

```ts
export interface ActiveRow { inFlight: number; errors: number }
/** Rows with work in flight (running or waiting on you), in the given order. */
export const activeOnly = <T extends ActiveRow>(rows: T[]): T[] => rows.filter((r) => r.inFlight > 0);
/** What Home leaves out: how many rows aren't shown, and how many of those have problems to fix. */
export function hiddenCounts(all: ActiveRow[]): { hidden: number; withProblems: number };
```

`hiddenCounts` counts rows with `inFlight <= 0`, and of those the ones with `errors > 0`.

### PipelineRows with `activeOnly`

Let `scoped` be `rows.data` filtered by `project.has` (as today) and `list` be `activeOnly(scoped)`.

| State | What shows |
|---|---|
| Loading (`rows.data` null) | nothing, as today |
| Error | `<Err>`, as today |
| `scoped` empty | "No pipelines yet. Make one." (unchanged) |
| `scoped` not empty, `list` empty | `<p className="dim" data-testid="ov-none-active">` "Nothing in flight right now. **All pipelines**" (a link button opening Pipelines), plus the problems note below when any |
| `list` not empty | the table (grouped as today, from `list`), then the footer line |

Footer line (`<p className="small dim" data-testid="ov-hidden">`), shown when `hidden > 0`:
"N more not active. **All pipelines**", where N is `hidden`. When `withProblems > 0`, append
" · " and, in `bad` styling, "K with problems to fix" (`data-testid="ov-hidden-problems"`). The
problems note in the empty state is the same span. **All pipelines** calls `nav.go("pipelines")`.

Without `activeOnly` (Pipelines page) nothing changes: `list` is `scoped`, there is no footer.

Grouping: group headings and their "· N pipelines" count are computed from `list`, so on Home a
project heading appears only when one of its pipelines is active and counts active pipelines. The
`grouped` test (`list.some(r => project.of(r.id) !== null)`) also uses `list`.

The bulk bar is only drawn with `bulk`, so Home still has no bulk bar. `usePulse` keeps reading
`rows.data` (all rows) so a row that appears doesn't miss its pulse state.

### Overview

```tsx
<section className="home-section">
  <h2 className="cap">Active pipelines</h2>
  <PipelineRows activeOnly />
</section>
```

### Refresh

Unchanged: `pipeline.overview` reloads on `work.changed`, `needs.changed`, `config.changed`,
`app.ready`, `app.paused` and every 30 s, so rows come and go as items start and finish.

## Edge cases

- Item waiting on the owner (Needs you) only: `inFlight > 0`, row shows.
- Pipeline stopped with items held mid-way: `inFlight` counts any work in stage `running` or
  `needs_you` whatever the pipeline's state, so it shows while such items exist, with **Start** on
  its row. The filter never looks at `running`/`paused`, only at `inFlight`.
- Paused pipeline draining: shows until it reads **Empty**, then drops off.
- Test items count in `inFlight` as today; a pipeline running only a test item shows.
- Project chosen with pipelines but none active: the "Nothing in flight" message; the scoped
  "No pipelines in <project> yet" state (from `Overview.tsx`) still covers a project with none.
- All projects, one project's pipelines all idle: that project's heading doesn't show.
- Only one active pipeline, in a project, others idle in "No project": still grouped (one heading),
  as the existing rule applies to `list`.
- Older engine without `errors` on a row: `errors` is required in `OverviewRow`; no special case.

## Tests

- New `test/pipeline-active-only.test.ts`:
  - `activeOnly` keeps rows with `inFlight > 0`, drops `0`, keeps order.
  - `hiddenCounts` on a mix: hidden counts idle rows, `withProblems` counts idle rows with
    `errors > 0` only (an active row with errors isn't counted).
  - Source checks (PipelineRows needs app hooks to render): `PipelineRows.tsx` contains
    `activeOnly`, `ov-none-active`, `ov-hidden`, "Nothing in flight right now", "All pipelines",
    and still "No pipelines yet"; `Overview.tsx` contains `<PipelineRows activeOnly />` and
    "Active pipelines".
- `test/pipeline-bulk.test.ts` wiring test: Overview now matches `/<PipelineRows activeOnly \/>/`;
  Pipelines still matches `/<PipelineRows bulk \/>/` and must not contain `activeOnly`.
- Existing `test/pipeline-row-counts.test.ts` and `test/user-guide.test.ts` keep passing.
  (`test/home.test.ts` is about the Night Shift home folder, not the Home page; it isn't touched.)
- `npm run typecheck` and `npm test`.

## Risks

- **Problems hidden:** an idle pipeline that can't start drops off Home. Mitigated by the
  "K with problems to fix" note and by Needs attention, which still lists intake problems.
- **Lost controls:** Start for idle pipelines is no longer on Home; owners must go to Pipelines.
  The footer link keeps that one click away.
- **Rows jumping:** rows appear and disappear as work starts and ends, which shifts the table.
  Accepted as asked (no linger).
- **Brittle source-text tests:** they break on reformatting but fail loudly; the logic itself is
  unit-tested through `active.ts`.
