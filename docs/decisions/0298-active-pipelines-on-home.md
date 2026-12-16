# 0298: Only show active pipelines on the homepage (#298)

**What was built.** Home's pipeline table, now headed **Active pipelines**, lists only pipelines with work in flight (`inFlight > 0`). Two pure helpers in the new `src/renderer/pages/home/active.ts` do the work: `activeOnly(rows)` and `hiddenCounts(rows)`, which returns `{ hidden, withProblems }`. They sit in their own file, like `bulk.ts`, so they can be tested without app hooks. `PipelineRows` gets an `activeOnly` prop (default `false`) and `Overview.tsx` renders `<PipelineRows activeOnly />`. If there are pipelines but none in flight, Home shows "Nothing in flight right now. **All pipelines**". Under the table it shows "N more not active. **All pipelines**", plus a red "K with problems to fix" when some hidden pipelines have errors. Both links open Pipelines. Project grouping, group headings and their "· N pipelines" counts all use the filtered list. The Pipelines page (`<PipelineRows bulk />`), first run and the "No pipelines yet" states are unchanged. USER-GUIDE is updated in four places: the glossary, the Home bullet, the Pipelines intro and `ns run --only`. Tests: the new `test/pipeline-active-only.test.ts` (helper unit tests plus source checks) and an updated wiring test in `test/pipeline-bulk.test.ts`.

**Decisions taken** (nobody answered the issue's open questions, so these are the assessment's defaults):
- "In flight" is the existing `inFlight` count, which already includes `needs_you` work (`src/core/runs.ts`). So a pipeline waiting on the owner still shows, and the engine and IPC are unchanged.
- The filter looks only at `inFlight`, not at running, paused or stopped. A stopped pipeline with held items still shows, with **Start**.
- No linger: a row goes on the next refresh after its last item finishes. The existing `work.changed` refresh is enough.
- Rename the section to **Active pipelines** and link to Pipelines for the full list. Start for idle pipelines now lives only on Pipelines.
- Idle pipelines with problems aren't hidden silently: the footer counts them.
- `usePulse` still reads all rows, so a row that appears doesn't miss its pulse state.

**Alternatives turned down:**
- Lingering finished rows for a while, or a setting to show every pipeline on Home.
- Filtering by running or paused state instead of by work in flight.
- Keeping problem pipelines listed on Home even when they're idle.
- Changing the `pipeline.overview` call or the engine.

**Notes:** `npm run typecheck` and `npm test` passed (1647 tests). The app wasn't run (plan step 6), so the Home states haven't been checked by eye. Rows appearing and disappearing will shift the table; the spec accepts that.
