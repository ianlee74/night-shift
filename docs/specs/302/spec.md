---
issue: 302
type: Feature
risk: low
files_touched:
  - src/renderer/pages/Work.tsx
  - src/renderer/pages/work/totals.ts
  - src/renderer/pages/work/types.ts
  - src/renderer/pages/work/work.css
  - test/work-ref-totals.test.ts
  - docs/USER-GUIDE.md
---

# Spec for #302: Add ref level cost summary and runtime for work

## Goal

On the Work page with **Group by ref** on, each group heading row shows the total **Run time** and
the total **Cost** of the items in that group, in the Run time and Cost columns. You can then see
what one issue has cost across all its pipelines without adding up rows.

## Scope

1. **A pure helper** in `src/renderer/pages/work/totals.ts` (no React; today the file imports only
   types):
   - `LedgerExtra` moves from `Work.tsx` to `src/renderer/pages/work/types.ts`, unchanged, and is
     exported.
   - `ranFor(x, now)` moves from `Work.tsx` to `totals.ts`, unchanged, and is exported. `Work.tsx`
     imports both.
   - New `refTotals(extras: (LedgerExtra | undefined)[], now: number): RefTotals`, with:

     ```ts
     export interface RefTotals {
       ms: number;        // sum of ranFor(x, now) over the items with ledger data
       timed: boolean;    // some item has runMs > 0 or a running step run
       running: boolean;  // some item has a step run going now (runningSince non-empty)
       cost: number | null; // sum of the known costUsd values; null when none is known
       calls: number;     // sum of calls
       unknown: number;   // items with calls > 0 and costUsd null
     }
     ```

     `undefined` entries (rows with no ledger data) add nothing.
2. **The heading row** in `Work.tsx` (`tr.wk-group`):
   - Collect the group's members with the same test the "N items" count uses today
     (`refKey(r) === key` over `rows`), then call `refTotals(members.map((r) => extras.get(r.id)),
     now)`.
   - With `hasExtra`, the row becomes three cells:
     - the label cell, `colSpan={7}` (#, Ref, Title, Pipeline, Stage, Step, Age), with today's
       content;
     - a Run time cell, `className="num mono"`, `data-testid={`work-group-runtime-${key}`}`;
     - a Cost cell, `className="num mono"`, `data-testid={`work-group-cost-${key}`}`.
   - Without `hasExtra`, the row stays one cell, `colSpan={6}`, as today.
3. **CSS** (`work.css`): the total cells use the existing `.wk-table tr.wk-group td` style, which is
   bold on the panel background. Keep the label cell's `white-space` as today. The numbers are
   right-aligned through `.num`, the same as the columns below.
4. **Guide:** the Group by ref bullet in `docs/USER-GUIDE.md` describes the totals.

## Non-goals

- No new host command and no change to `work.ledger`. The totals cover only the rows shown, not all
  history.
- No change to the CLI (`ns work list --group-ref`).
- No totals for items without a reference: they have no heading.
- No change to grouping order, `groupByRef`, paging or filters.
- No AI-call count shown as text. It is in the tooltip only.

## Behaviour

- **Members:** a group's totals cover exactly the rows counted in its "N items". That is the rows
  after the chip, search, Pipeline and Stage filters, from the items loaded so far. As more pages
  load or filters change, the totals change with them.
- **Run time cell:**
  - It shows `age(t.ms)` when `t.timed`, and is empty otherwise, like the per-item cell.
  - It re-renders with `now` (`useNow`), so it keeps counting while any member has a running step.
  - Tooltip: "Run time of the N items shown, added up". When `t.running` it adds " · running now".
    N is the group size, with "item" for 1.
- **Cost cell:**
  - It shows `money(t.cost)` when `t.calls > 0`, and is empty otherwise, like the per-item cell.
    When calls exist but no cost is known, `money(null)` shows "—", the same as a per-item cell.
  - Tooltip, when `t.calls > 0`: "N AI calls across the items shown". When `t.unknown > 0` it adds
    "; K item(s) without a known cost". When there are no calls: "No AI calls".
  - Partly known costs are summed from the known ones.
- **No ledger (`hasExtra` false):** the heading is exactly today's single cell.

## Edge cases

- **A single-item group:** its totals equal that item's cells.
- **A row with no entry in `extras`:** for example a needs-only row merged in from past the loaded
  page whose ledger row isn't loaded. It adds nothing to the totals but still counts in "N items".
  The tooltip's "items shown" wording covers this.
- **Every member has no calls and no run time:** both cells are empty.
- **Several running steps in one item, or running items in several pipelines:** each running step
  adds `now - started`, as `ranFor` already does.
- **A clock skew where `started` is after `now`:** `ranFor` clamps each running step to at least 0.
- **A group split across paging:** older items that aren't loaded yet are missing until you scroll.
  The tooltip says "items shown". A `ref:` search loads that reference's whole history, so it gives
  the full total.
- **Case-different refs:** these are grouped by `refKey` (lower-cased `full`), and the totals use
  the same key.

## Tests that prove it

- `test/work-ref-totals.test.ts`, which imports only `src/renderer/pages/work/totals.js`:
  - It sums `runMs` and running time: two items `{runMs: 1000}` and
    `{runMs: 500, runningSince: [now - 2000]}` give `ms` 3500, `timed` true and `running` true.
  - With no time at all, `{runMs: 0}` items and `undefined` entries give `ms` 0 and `timed` false.
  - It sums known costs and calls: `{costUsd: 0.5, calls: 2}`, `{costUsd: null, calls: 0}` and
    `{costUsd: 1.25, calls: 3}` give `cost` 1.75, `calls` 5 and `unknown` 0.
  - It counts unknown costs: `{costUsd: null, calls: 2}` alone gives `cost` null, `calls` 2 and
    `unknown` 1. Mixed with `{costUsd: 0.1, calls: 1}` it gives `cost` 0.1 and `unknown` 1.
  - An empty list gives
    `{ms: 0, timed: false, running: false, cost: null, calls: 0, unknown: 0}`.
  - `ranFor` still clamps a future start to 0.
- `test/user-guide.test.ts` and `test/doc-links.test.ts` pass with the guide change.
- The heading cells (layout, ticking) are checked by hand in the app with Group by ref on. Existing
  tests don't render the Work page.
- `npm run typecheck` and `npm test` pass.

## Risks

- **Column alignment:** the label cell's `colSpan` must equal the number of columns before Run time
  (7 with the ledger). If a column is added later and the span isn't updated, the totals land under
  the wrong headers. A comment next to the span names the columns it covers.
- **Partial totals can mislead:** a group can be cut by paging or filters. This is mitigated by the
  "items shown" tooltip wording and by `ref:` searches, which load full history.
- **Render cost:** the members are found per heading by filtering `rows`, as the count already
  does, and the page re-renders every `now` tick. For a few hundred rows this is negligible. If it
  shows up, precompute a `Map<key, members>` once per render.
