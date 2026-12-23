# 0345: Spend report for AI provider usage (#345)

**What was built.** Spend has a new second tab, **AI providers**: range bar, **Cost** / **Tokens** / **AI calls** tiles, a **Cost by AI provider** chart, a **Providers and models** table (models nested under each provider) and CSV export. Summary shows the same chart beside **Cost over time**, or below it when there isn't room, with a **See providers and models** link. `usageSummary` (`src/host/reports.ts`) takes `providers: true` and returns `providers`: a cost series and one row per provider. **Breakdown** by provider now shows names, not ids. USER-GUIDE and SPEC were updated. Tests: new `provider-usage`, `provider-report` and `chart-size`; `m8` and `projects-engine` extended.

**Decisions taken** (the first two are the intent's assumed answers; the owner hasn't confirmed them):
- The report is its own tab, because the issue separates it from the Summary tab.
- The chart shows cost over time stacked by provider. Tokens, calls and models are in the report. **Cost over time** keeps **Stack by** pipeline and model only.
- The report is built from the rows already read for the totals, so the figures always add up and follow the range and project. It is returned only when asked for, so other callers' answers don't grow.
- Calls are grouped by provider, then model, so a model used through two providers is listed under each. A failover call counts under the provider that answered.
- The key stays the provider's id. The label is its name, `Name (id)` when names clash, or `<id> (removed)`.
- Unknown costs show as "—" and are counted, never shown as $0. Notes under the chart give the API-equivalent amount and the calls it leaves out.
- Tabs keep their own ranges, except that Summary's link carries its range, custom dates and compare setting. The build also carries the moment the range was chosen, so the figures match exactly.
- All Spend charts, API usage's included, are drawn at their measured width (320 to 760), so text stays legible in a half-width card.

**Alternatives turned down:**
- A media query for the two charts: the side menu and the Assistant's panel take room too, so the window's width doesn't tell. An auto-fit grid is used.
- Scaling the 760-wide chart down to its card: its 11 px text would shrink to about 6 px.
- Subtotal lines in the CSV: a column could no longer be summed. Summary's own CSV is unchanged.
- Matching colours between the two charts, a schema change, and new data for `/analyze spend`: out of scope.

**Notes:** typecheck, build and the full test suite passed in the build session. The new screens were **not looked at in the app**: wide window, 900 px, Assistant's panel open, both themes, hover figures and the link's range still need a check by hand. `npm run e2e` failed before opening any page; it wasn't run on `main` to compare.
