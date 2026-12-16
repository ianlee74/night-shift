# Plan for #293: Stop and pause all

1. **Selection and run helpers.** Add `src/renderer/pages/home/bulk.ts` (no React):
   - `stoppable(rows)`: rows with `running`.
   - `pausable(rows)`: rows with `running && !paused && heldBy !== "focus"`.
   - `countLabel(n)`: `1 pipeline` / `N pipelines`.
   - `runBulk(rows, verb, fn)`: awaits `fn(row.id)` for each row in order, catches each failure, and
     throws one `Error("Couldn't <verb> F of N: Name: msg; …")` at the end if any failed.
   It takes a minimal row type (`id`, `name`, `running`, `paused?`, `heldBy?`) so it doesn't import
   from `PipelineRows.tsx`. Check: `npm run typecheck`.

2. **Tests for the helpers.** Add `test/pipeline-bulk.test.ts` with the cases in spec.md ("Tests that
   prove it"), except the source checks. Check: `npx vitest run test/pipeline-bulk.test.ts`.

3. **The bar in PipelineRows.** In `src/renderer/pages/home/PipelineRows.tsx`:
   - `export function PipelineRows({ bulk = false }: { bulk?: boolean } = {})`.
   - After the empty-state return, compute `toStop = stoppable(list)` and `toPause = pausable(list)`.
   - `stopAll`: `window.confirm(...)` with the spec's text; on OK `setToggling("*bulk")` and
     `toggle.run(() => runBulk(toStop, "stop", (id) => call("pipeline.stop", { id })))`, then
     `rows.reload()`. `pauseAll` the same with `pipeline.pause` and no confirm.
   - When `bulk`, render before the `<table>` a `<div className="row ov-bulk">` with a grow spacer,
     **Pause all listed** (`data-testid="pipelines-pause-all"`) and **Stop all listed**
     (`data-testid="pipelines-stop-all"`), disabled and titled as in spec.md, and
     `{toggling === "*bulk" && <Err error={toggle.error} />}` below them. Wrap the bar and table in a
     fragment.
   - Update the component's doc comment to mention the bar.
   Check: `npm run typecheck`.

4. **Turn it on for the Pipelines page only.** In `src/renderer/pages/Pipelines.tsx` `List`, change
   `<PipelineRows />` to `<PipelineRows bulk />`. Leave `Overview.tsx` alone. Add the source checks
   to `test/pipeline-bulk.test.ts`. Check: `npx vitest run test/pipeline-bulk.test.ts`.

5. **Styling.** In `src/renderer/styles.css` add `.ov-bulk` (small gap between the buttons, margin
   below so the bar sits clear of the table header). Check: run the app (`npm run dev`), open
   Pipelines, compare with design.md; open Home and see no bar.

6. **User guide.** In `docs/USER-GUIDE.md`:
   - `## Pipelines`: add a paragraph on **Pause all listed** and **Stop all listed** (spec wording:
     what each covers, the project filter, the confirmation, disabled states, not on Home).
   - The pause bullets under "How work runs" (around the **Pause all** / **Pause** bullets): one
     sentence saying the list's **Pause all listed** sets each listed pipeline's own pause (as each
     row's Pause does), while the header's **Pause all** holds the app or a project without touching
     them, and **Resume all**/**Resume** differ accordingly.
   Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

7. **Full check.** `npm run typecheck` and `npm test`; then the manual check in spec.md with two
   projects. Commit.
