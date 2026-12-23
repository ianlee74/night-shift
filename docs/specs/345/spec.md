---
issue: 345
type: Feature
risk: low
files_touched:
  - src/shared/ui.ts
  - src/host/reports.ts
  - src/host/engine-commands.ts
  - src/renderer/pages/Spend.tsx
  - src/renderer/pages/spend/Summary.tsx
  - src/renderer/pages/spend/Providers.tsx
  - src/renderer/pages/spend/ProviderReport.tsx
  - src/renderer/pages/spend/ApiUsage.tsx
  - src/renderer/pages/spend/shared.tsx
  - src/renderer/pages/spend/chart-size.ts
  - src/renderer/pages/spend/spend.css
  - test/provider-usage.test.ts
  - test/provider-report.test.ts
  - test/chart-size.test.ts
  - test/m8.test.ts
  - test/projects-engine.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #345: Spend report for AI provider usage

## Goal

Spend gets an **AI providers** tab that lists every provider used in the range, with its models
nested under it and the cost, tokens and AI calls of each. Summary gets a second chart, **Cost by AI
provider**, beside **Cost over time**.

The intent's open questions are unanswered, so its assumptions apply; [intent.md](intent.md) lists
them.

## Scope

1. `usage.summary` can return a provider report, from the same calls as its totals.
2. A new Spend tab, **AI providers**.
3. A provider chart on Summary, side by side with the existing one when there is room.
4. Charts stay legible when narrow.
5. Summary's **Breakdown** by provider shows names in place of ids, so one page doesn't name the
   same provider two ways.
6. The user guide and `docs/SPEC.md`.

## Non-goals

- No schema change or migration. `ai_calls` already has provider, model, cost, cost source and tokens.
- No change to what is recorded, how calls are priced, or budgets.
- No new **Stack by** option on **Cost over time**: it keeps pipeline and model.
- No change to Summary's CSV. The new tab exports the provider figures.
- No range shared between tabs, apart from the link described below.
- No matching of colours between the two charts. Each has its own legend.
- No new data for the Assistant's `/analyze spend`, and no change to Home or the project pages.

## Behaviour

### Data: `usage.summary`

`UsageArgs` gets `providers?: boolean`. Only `true` turns it on. Then the result carries
`providers`; otherwise the field is absent and callers such as Home, the project totals and the
Assistant get the same size of answer as today.

```ts
/** src/shared/ui.ts */
export interface UsageFigures {
  cost: number;
  apiEquivalent: number;
  unknownCost: number;
  tokens: number;
  runs: number;
  avgCost: number;
  /** Same key in the comparison range (null: not there); absent when not comparing. */
  prev?: { cost: number; runs: number; avgCost: number } | null;
}
export interface ProviderUsage extends UsageFigures {
  /** The provider's id. */
  key: string;
  label: string;
  /** `model` is null for calls recorded without one. */
  models: (UsageFigures & { model: string | null })[];
}
// UsageSummary gains:
//   providers?: { series: UsageSummary["series"]; rows: ProviderUsage[] };
// and each breakdown row gains `label?: string`, set only when `by` is "provider".
```

- **Same rows.** The report is built from the rows `usageSummary` has already read, so the range,
  the project filter and the totals always agree. There is no second query.
- **Grouping.** By the provider that made the call (`ai_calls.provider`), then by model. A failover
  call counts under the provider that answered, not the one it stood in for.
- **Sums.** Summed over the provider rows, `cost`, `apiEquivalent`, `unknownCost`, `tokens` and
  `runs` equal `totals`. Summed over a provider's models, they equal that provider's row. Failed
  calls are included.
- **Order.** Cost, highest first; then AI calls; then label. Models use the same order.
- **Labels.** The key stays the id:
  - a configured provider: its name;
  - a name that two or more configured providers share: `Name (id)` for each of them;
  - a provider no longer configured: `<id> (removed)`, as API usage does.
- **Models.** A null or empty model becomes `model: null`. Model names are shown as recorded.
- **Series.** Built by the same code as the existing one: extract it to a local `seriesOf(rows,
  keyOf)` that both use. The buckets, the top six keys by cost and the folded `other` are the same.
  `rows` still lists every provider.
- **Comparison.** With `compare`, provider and model rows get `prev`, with the rule breakdown rows
  use now. A model's `prev` is looked up under the same provider. A provider or model that was only
  in the previous range isn't listed, as in **Breakdown**.
- The command's summary text in `engine-commands.ts` says that `providers: true` adds each AI
  provider with its models.

### AI providers tab

`Spend.tsx` gets the tab `{ id: "providers", label: "AI providers" }`, second, after **Summary**.
`params.tab: "providers"` opens it. The file's header comment is updated.

From top to bottom (exact labels are in [design.md](design.md)):

- the usual range bar, with **Compare to previous** on and **7 days** chosen at first;
- tiles: **Cost**, **Tokens** and **AI calls**, with the notes Summary gives them;
- the **Cost by AI provider** chart, the same component as on Summary;
- **Providers and models**: a table with a bold row per provider and its models indented below,
  always expanded.

Like the other tabs, it keeps its own range. The one exception is the link on Summary's provider
chart, **See providers and models**: it opens this tab with Summary's range, custom dates and
**Compare to previous** setting, so the figures match the chart just clicked. Pressing the tab
itself starts at the defaults.

### Table

Columns: **AI provider and model**, **Cost**, **API-equivalent**, **Tokens**, **AI calls**,
**Average**, **Cost unknown**. They format like **Breakdown**'s, with `CellTrend` on **Cost**, **AI
calls** and **Average**.

If every call in a row has an unknown cost, **Cost** and **Average** show "—", not "$0.0000", and
have no trend arrow. A row whose calls are known to cost 0 still shows the zero.

### Cost by AI provider chart

- Stacked by provider, cost only, using the shared `Chart` with `labelOf` from the rows' labels.
- Under the chart, when they apply:
  - "$X of this is API-equivalent, not billed.";
  - "N calls with cost unknown aren't in this chart." ("1 call with cost unknown isn't in this
    chart.").
- With no known cost, the card shows "No cost recorded in this range.", and the unknown-cost note
  still shows below it. So a provider with only unknown-cost calls is never silently missing.

### Summary

- Summary asks for `providers: true` in its one `usage.summary` call.
- The two chart cards sit in a `.spend-charts` grid: **Cost over time** first, **Cost by AI
  provider** second. The columns are `repeat(auto-fit, minmax(min(100%, 420px), 1fr))`. They depend
  on the room in the page, not the window's width, because the side menu and the Assistant's panel
  take room too. A media query would get this wrong.
- `.card + .card` adds a top margin, which must be reset inside the grid so the cards line up.
- **Breakdown** by provider shows `label ?? key`. The CSV keeps the id.

### Charts at narrow widths

The chart is drawn 760 units wide and scaled to its card. At half width its 11 px text would shrink to
about 6 px. So `Chart` measures its wrapper with a `ResizeObserver` (as `preview.tsx` does) and uses
that width for the drawing:

- `chartWidth(measured)` in the new `chart-size.ts`: the measured width, held between 320 and 760,
  and 760 when it isn't known. At 760 or more, charts look exactly as they do now.
- `labelStep(points, width)`: the time labels' spacing, for about one label per 70 units. At 760 it
  gives today's `ceil(n / 10)`.
- The wrapper must be there, or a callback ref used, when the chart goes from empty to filled, so it
  is measured then too. Hooks go before the early return for an empty chart.

This applies to API usage's chart as well.

### CSV

The new tab's **Export CSV** saves `night-shift-ai-providers-<from>-to-<to>.csv`:

1. `provider_id, provider, model, cost_usd, api_equivalent_usd, calls_with_unknown_cost, tokens,
   runs, avg_cost_usd`: one line per provider and model. There are no provider subtotal lines, so a
   column can be summed. `model` is empty when it wasn't recorded.
2. An empty line, then `bucket_start` and one column per series key (provider ids).

A pure function `providerCsv(report)` returns the rows, and the existing `csv()` writes them.

## Edge cases

- **No AI calls in the range:** the chart shows "No cost recorded in this range."; the table shows
  "No AI calls in this range.".
- **Same model under two providers:** one row under each. **Breakdown** by model still adds them up.
- **A call that failed before a model was picked:** listed as "(no model recorded)".
- **A failed call with no usage:** counts as an AI call with cost unknown, as in the totals today.
- **More than six providers:** the chart folds the rest into `other`; the table lists all of them.
- **A provider whose id is `other`:** if there are also more than six providers, its bar merges with
  the folded ones. The existing charts do the same. The table is right.
- **A provider renamed:** past calls show the new name, because the id is the key.
- **A provider removed and added again with the same id:** it shows as the configured one.
- **A provider turned off:** still configured, so it shows by name.
- **A project is chosen:** only its pipelines' calls, and calls with no pipeline made for it.
- **Custom ranges over 400 days:** the chart stops at 400 buckets, as now. The table covers the
  whole range.

## Tests that prove it

New `test/provider-usage.test.ts` (`usageSummary` on an in-memory engine, set up as in
`test/usage-trend.test.ts`):

- one model under two providers gives a row under each, with its own figures;
- a null model gives `model: null`, and its calls are counted;
- labels: configured, removed, and two providers with one name;
- the sums of `cost`, `apiEquivalent`, `unknownCost`, `tokens` and `runs` over providers equal
  `totals`, and over models equal the provider's, with a mix of vendor, API-equivalent,
  unknown-cost, failed and failover calls (compare costs with `toBeCloseTo`);
- a failover call is under the provider that answered;
- `prev` on a provider and on a model; null for one that is new, including a model that was used
  before only under another provider; no `prev` when compare is off;
- seven providers: the series has six keys and `other`, the rows have all seven, and the points sum
  to the total cost;
- `providers` is absent unless asked for;
- `by: "provider"` breakdown rows have a `label`; other groupings don't.

Existing tests extended:

- `test/m8.test.ts`: `usage.summary` through `dispatch` returns `providers` when asked, and the
  existing assertions still hold.
- `test/projects-engine.test.ts`: with a project chosen, the provider rows sum to that project's
  totals.

New `test/provider-report.test.ts` (`renderToStaticMarkup`):

- the table lists the providers and their models, shows "(no model recorded)", and shows "—" for a
  row with only unknown costs but a zero for a known cost of 0;
- the empty message;
- the chart card's two notes, in singular and plural, including when no cost is known;
- `providerCsv`: the header, one line per provider and model, no subtotals, and the series block.

New `test/chart-size.test.ts`: `chartWidth` at 0, 200, 508, 760 and 1200; `labelStep` equals
`ceil(n / 10)` at 760 and is larger at 400.

`test/user-guide.test.ts` and `test/doc-links.test.ts` pass. So do `npm run typecheck` and
`npm test`.

By hand, in the light and dark themes: both charts at a wide window, at the 900 px minimum, and with
the Assistant's panel open; the hover figures; the link from Summary carrying a 30-day range.

## Risks

- **The shared chart changes.** Measuring its width touches all three charts in Spend. At 760 or
  wider nothing should look different; check API usage and Summary by hand.
- **Figures that don't add up** would make the report useless. Building it from the same rows as the
  totals, with tests on the sums, guards against that.
- **Unknown costs understate a provider.** The notes and the **Cost unknown** column say so, but the
  chart can still make such a provider look cheap.
- **Cost of the query.** Summary groups its rows once more. The new grouping should push into its
  arrays, not copy them as `groupRows` does, which is slow for a provider with many calls.
- **Assumed answers.** The owner hasn't confirmed the new tab or cost over time. Moving the table
  into Summary, or drawing one total per provider, would change the renderer only.
