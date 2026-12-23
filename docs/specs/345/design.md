# Design for #345

Labels in **bold** are exact.

## Spend's tabs

**Summary** · **AI providers** · **AI calls** · **API usage**

The new tab's test id is `spend-tab-providers`.

## Summary

Only the chart row changes. With room for both:

```
 Cost      Tokens     AI calls    Average per call   …

┌ Cost over time ──── Stack by [pipeline ▾] ┐ ┌ Cost by AI provider ─────────────────────┐
│  $4 ┤        █                            │ │  $4 ┤        █                           │
│  $2 ┤  █  █  █  █                         │ │  $2 ┤  █  █  █  █                        │
│   0 ┴──────────────                       │ │   0 ┴──────────────                      │
│ Hover a bar for its figures.              │ │ Hover a bar for its figures.             │
│ ■ Fix bugs  ■ Reviews                     │ │ ■ Claude Code  ■ OpenAI                  │
│                                           │ │ $3.10 of this is API-equivalent, not     │
│                                           │ │ billed. 4 calls with cost unknown aren't │
│                                           │ │ in this chart.                           │
│                                           │ │ See providers and models                 │
└───────────────────────────────────────────┘ └──────────────────────────────────────────┘

┌ Breakdown ───────────────────────────────────────────────────────────── By [pipeline ▾] ┐
```

- When the page has less room than two 420 px cards need, the provider chart goes below **Cost over
  time**, at full width.
- **See providers and models** is a link-style button (`spend-see-providers`). It opens the **AI
  providers** tab with the same range.
- The card's test id is `provider-chart`. The chart's `aria-label` is "Cost by AI provider".
- **Breakdown** by provider shows provider names where it showed ids.

## AI providers

```
[Today] [7 days] [30 days] [This month] [Custom]   (•) Compare to previous    Refresh  Export CSV

 Cost              Tokens     AI calls
 $12.40            3.1M       214
 ▲ 8.0% vs prev.   …          4 with cost unknown

┌ Cost by AI provider ────────────────────────────────────────────────────────────────────┐
│ (the same chart and notes as on Summary, without the link)                              │
└─────────────────────────────────────────────────────────────────────────────────────────┘

┌ Providers and models ───────────────────────────────────────────────────────────────────┐
│ AI provider and model      Cost   API-equivalent   Tokens  AI calls  Average  Cost unknown│
│ Claude Code              $9.30 ▲           $9.30     2.4M       150   $0.062              │
│    claude-opus-5-6       $8.10             $8.10     1.9M        90   $0.090              │
│    claude-haiku-5-5      $1.20             $1.20   500.0k        60   $0.020              │
│ OpenAI                   $3.10 ▼                   700.0k        60   $0.052              │
│    …                                                                                    │
│ old-api (removed)            —                          0         4        —            4 │
│    (no model recorded)       —                          0         4        —            4 │
│                                                                                         │
│ Calls that went to a backup provider count under the provider that answered.            │
│ API-equivalent is what a subscription's usage would cost at API prices; it isn't billed.│
│ Cost unknown counts calls that failed before reporting usage, or whose model has no     │
│ price (Settings → AI → Accounts & models).                                              │
└─────────────────────────────────────────────────────────────────────────────────────────┘
```

(The sketch's figures are made up.)

- Provider rows are bold. Model rows are indented, in the same table, so the columns line up.
- The notes under the tiles are Summary's: "$X API-equivalent" and "N with cost unknown".
- Trend arrows and **new** work as in **Breakdown**: cost and average are green when down and red
  when up, and counts are uncoloured.
- Test ids: `provider-totals` for the tiles and `provider-table` for the table.

## States

| State | Shows |
| --- | --- |
| Loading | The usual loading line under the range bar |
| Error | The usual error line |
| No calls in the range | "No cost recorded in this range." in the chart card; "No AI calls in this range." in place of the table |
| Calls, but no known cost | "No cost recorded in this range." and "N calls with cost unknown aren't in this chart."; the table lists the calls with "—" for cost |
| One project chosen | The page's "Showing <project>" line, and that project's calls only |

## API usage

The last sentence of the note under its table changes from "AI calls are on Summary." to "AI calls
are on Summary, AI providers and AI calls."

## docs/USER-GUIDE.md

In **Spend and budgets → Spend**:

- **Summary:** add **Cost by AI provider** beside **Cost over time** (below it when there isn't room),
  with its notes about API-equivalent and unknown costs, and the **See providers and models** link,
  which keeps the range.
- A new **AI providers** entry after **Summary**: the range bar, the tiles, the chart, and
  **Providers and models** with its columns. It says:
  - a model used through two providers is listed under each;
  - a failover call counts under the provider that answered;
  - a removed provider shows its id and "(removed)";
  - calls with no recorded model show as "(no model recorded)", and "—" means the cost isn't known;
  - **Export CSV** has one line per provider and model.
- Change "AI calls to providers are on Summary and AI calls, not here." to name **AI providers** too.
