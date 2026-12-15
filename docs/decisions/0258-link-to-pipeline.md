# 0258: Link to pipeline from work item (#258)

**What was built.** On an item's panel (**Work** and **Needs you**), the pipeline name on the dim line under the title is now a link-style button (`button.link wk-pipeline`, tooltip "Open pipeline <name>", test id `work-pipeline-link`). Clicking it, or Enter/Space, opens that pipeline on **Pipelines** in Live view. A new hook-free component `PipelineName` (`src/renderer/pages/work/PipelineName.tsx`) renders the button, or the old plain `wk-soft` span when the pipeline is unknown or no way to open it is given. `Inspector` gets an optional `onOpenPipeline` prop; `Work.tsx` passes `nav.go("pipelines", { id })`. `.wk-where button.link { font: inherit; }` keeps the line's font size. The user guide's "An item's page" says the name can be clicked. `test/work-pipeline-name.test.ts` covers the four spec cases.

**Decisions taken** (the intent's open questions were not answered by the owner; these are the spec's defaults):
- Only the pipeline name links. Branch steps ("at implement (running)") stay text.
- The link opens the pipeline as it is now, even for items that ran on an older version; the version label stays text.
- It works in every stage, and a deleted or unknown pipeline shows its id as plain text, not a broken link.
- `Inspector` takes a callback instead of calling `useNav()` itself, so the hook order before its early returns is untouched.
- `PipelineName` has no hooks so it can be tested with `renderToStaticMarkup` (the repo has no jsdom).
- No `mode` is passed: Pipelines opens in Live unless `mode` is `edit`.
- The link's accent colour stands out from the dim line on purpose, so it reads as clickable.

**Alternatives turned down:**
- Making branch steps open the canvas with that step selected: needs a new Pipelines parameter.
- Linking the Work list's **Pipeline** column: a second click target would fight the row click that selects the item.
- Opening a past pipeline version: the canvas has no way to show one.
- A way back from Pipelines to the same item: the app has no back history.

**Not done:** the build ran without shell access, so `npm ci`, `npm run typecheck`, `npm test` and the hand check in `npm run dev` were not run; the change is unverified by them.
