# 0293: Stop and pause all (#293)

**What was built.** On the Pipelines page, a bar above the pipelines table has **Pause all listed** and **Stop all listed**. They act on exactly the rows in view: the chosen project's pipelines, or all of them while all projects are shown. The bar is opt-in through a `bulk` prop on the shared `PipelineRows`, passed only by `Pipelines.tsx`. The new file `src/renderer/pages/home/bulk.ts` (no React) holds `stoppable` (running rows, including running-and-paused), `pausable` (running, not paused, not held by `ns run --only`, the same rule as a row's Pause), `countLabel` and `runBulk`. `runBulk` calls the existing `pipeline.pause` / `pipeline.stop` once per row, in list order, tries every row, and throws one `Couldn't stop F of N: Name: msg; …` error, which shows under the bar. The buttons are disabled when nothing qualifies or while any toggle is busy, and their tooltips give the count. Stop asks with `window.confirm`. Other changes: a `.ov-bulk` style, the USER-GUIDE Pipelines section, a note on how this differs from the header's **Pause all**, and `test/pipeline-bulk.test.ts`.

**Decisions taken** (the issue's open questions had no answers, so these are defaults):
- The labels say "listed" so they read as acting on the list, not the app. The tooltips and guide explain how they differ from the header's **Pause all** (`app.pause`), which holds the app or a project without touching each pipeline's own pause.
- The buttons call the per-pipeline commands from the renderer in sequence, with no new host command. The set of pipelines is the filtered rows at click time, so the project filter carries over.
- Stop all asks first, because a stop is saved in each pipeline (and exported with it). Pause all doesn't ask: it only drains, and Resume always works.
- Each call is tried even after a failure, so a partial failure leaves the rest changed and names the ones that failed.
- The helpers live in `bulk.ts` with a minimal row type, so they can be tested without app hooks and the clash with #292's rework of `PipelineRows` stays small.
- `runBulk` takes `(rows, verb, fn)`, as plan.md says, not the `(ids, call)` in spec.md's test list, so the error can name each failed pipeline.

**Alternatives turned down:**
- **Start all** / **Resume all**, or buttons that change into them. They could follow in a later issue.
- The bar on Home (Overview). The issue asks for the Pipelines page only.
- Per-project-group buttons (these could follow #292), a bulk host command, a CLI command or an Assistant skill.
- Changing the header's **Pause all** or the commands `pipeline.stop` / `pipeline.pause`.

**Notes:** The build step couldn't run `npm ci`, `npm run typecheck` or `npm test` because the shell was denied, so none of this has been verified by running it. The manual two-project check in the app hasn't been done either.
