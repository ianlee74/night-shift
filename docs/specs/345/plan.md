# Plan for #345

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **The provider report in `usage.summary`.**
   - Files: `src/shared/ui.ts`, `src/host/reports.ts`, `src/host/engine-commands.ts`, new
     `test/provider-usage.test.ts`, `test/m8.test.ts`, `test/projects-engine.test.ts`.
   - Add `UsageFigures`, `ProviderUsage`, `UsageSummary.providers` and the breakdown rows' optional
     `label`.
   - In `usageSummary`, extract the series code into `seriesOf(rows, keyOf)` and the per-group
     figures (with `prev`) into one helper that the breakdown and the new report share.
   - Add the `providers` argument, the grouping by provider and model, and the labels. Set `label`
     on breakdown rows when `by` is `provider`.
   - Update the command's summary text.
   - Check: the new and extended tests pass, and so do `test/usage-trend.test.ts` and
     `test/failover.test.ts`, unchanged.

2. **Charts that stay legible when narrow.**
   - Files: new `src/renderer/pages/spend/chart-size.ts`, `src/renderer/pages/spend/shared.tsx`, new
     `test/chart-size.test.ts`.
   - Add `chartWidth` and `labelStep`. In `Chart`, measure the wrapper and use them for the
     `viewBox` and the time labels.
   - Check: the test passes. In the app, Summary's and API usage's charts look the same as before
     in a wide window. In a narrow one the text stays 11 px and the time labels don't overlap.
     Switching from an empty range to a filled one still measures the chart.

3. **The report's parts.**
   - Files: new `src/renderer/pages/spend/ProviderReport.tsx`, new `test/provider-report.test.ts`,
     `src/renderer/pages/spend/spend.css`.
   - Add `ProviderChart` (the card, with its notes and an optional link), `ProviderTable` and
     `providerCsv`. They take data as props and call no commands, so they can be tested.
   - Add the styles for provider rows and indented model rows.
   - Check: the test passes.

4. **The AI providers tab.**
   - Files: new `src/renderer/pages/spend/Providers.tsx`, `src/renderer/pages/Spend.tsx`,
     `src/renderer/pages/spend/ApiUsage.tsx`, `src/renderer/pages/spend/shared.tsx`.
   - Build the tab from the range bar, three tiles, the chart, the table and the export. It takes an
     optional starting range, custom dates and compare setting.
   - Add the tab second in `TABS`, handle `params.tab: "providers"`, and update the header comment.
   - Update the sentence at the foot of API usage, and `shared.tsx`'s comment about which tabs
     share it.
   - Check: the figures equal Summary's for the same range, with all projects and with one chosen.
     The CSV opens with the columns in the spec.

5. **The chart on Summary.**
   - Files: `src/renderer/pages/spend/Summary.tsx`, `src/renderer/pages/Spend.tsx`,
     `src/renderer/pages/spend/spend.css`.
   - Ask for `providers: true`. Put the two chart cards in `.spend-charts` and reset the second
     card's top margin there. Show `label ?? key` in **Breakdown**.
   - Wire **See providers and models** to open the tab with Summary's range, custom dates and
     compare setting. Pressing a tab clears that starting state.
   - Check: side by side in a wide window; stacked at 900 px and with the Assistant's panel open;
     the link carries a 30-day range and a custom one.

6. **Docs.**
   - Files: `docs/USER-GUIDE.md`, `docs/SPEC.md`.
   - Make the guide changes listed in [design.md](design.md).
   - In `docs/SPEC.md`, section 9's **Spend** entry: `usage.summary` with `providers: true` returns
     the provider series and rows with nested models; the AI providers tab uses it; charts are drawn
     at the measured width.
   - Check: `test/user-guide.test.ts` and `test/doc-links.test.ts` pass. The labels in the guide
     match the app.
