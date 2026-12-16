# 0290: Make pipeline counts more visible (#290)

**What was built.** In the pipelines table (one `PipelineRows` component, shared by Home and Pipelines), a 0 in **In flight** or **Today** now shows in dim gray and a count of 1 or more in normal text, so active pipelines stand out from quiet ones. A new `Count` component in `src/renderer/pages/home/Count.tsx` renders `<span className="dim">0</span>` for 0 and the bare number otherwise. Both cells keep `num mono` and gain `ov-inflight-${id}` / `ov-today-${id}` test ids, following `ov-cost-`/`ov-runtime-`. USER-GUIDE: the Home **Pipelines** bullet says a 0 in In flight, Needs you and Today shows grayed out. Tests: `test/pipeline-row-counts.test.ts`.

**Decisions taken** (no answers were posted on the issue, so these are assumed defaults):
- Needs you is unchanged: dim 0 and an amber clickable count above 0. It is a call to action, and the issue says it "already does this".
- Reuse the global `.dim` class already used for the Needs you 0, so no new CSS and the contrast matches what users already see in both themes.
- Put `Count` in its own file with no hooks or `../../lib` imports, so a test can render it with `renderToStaticMarkup` without mocking the app's IPC hooks.
- Only exactly `0` is dimmed; any other value (even a bad negative one) prints as is, so it isn't hidden as gray.
- Guard the wiring with a source-text check that `PipelineRows.tsx` uses `<Count n={r.inFlight} />` and `<Count n={r.today} />`, because `PipelineRows` itself needs app hooks to render. Brittle on reformatting, but it fails loudly and is a one-line fix.

**Alternatives turned down:**
- Changing the Live summary on the pipeline canvas (`LiveSummary.tsx`) or other counts elsewhere: out of scope.
- Making Needs you white above 0 to match the others.
- Inlining the ternary in both cells instead of a shared, testable component.
- A tooltip, or any change to the data (`pipeline.overview`) or column headers.

**Notes:** `npm run typecheck` and `npm test` pass (1623 passed, 6 skipped). The app was not run, so the gray and white rendering wasn't checked by eye.
