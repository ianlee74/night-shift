# Plan for #353: List project on pipeline page

1. **The label function.** Files: `src/renderer/project-avatar.tsx`,
   `test/pipeline-project-label.test.ts` (new).
   - Export `pipelineProjectLabel(projectId: string | undefined, projects: { id: string; name: string }[], icons: Record<string, string>)`,
     returning what the table in `spec.md` says.
   - Markup: `<span className="pc-project" data-testid="canvas-project" title=…>`, holding
     `projectGroupIcon(…)` for a known project and `<span className="pc-project-name">`. Add `dim`
     to the wrapper for "No project" and an unknown id.
   - Keep the file free of imports from `lib.ts`, so the tests can go on importing it under
     `tsconfig.node.json`.
   - Check: write the function's tests from `spec.md` and run
     `npx vitest run test/pipeline-project-label.test.ts test/project-row-icon.test.ts`.

2. **Show it on the canvas.** Files: `src/renderer/pages/Pipelines.tsx`,
   `test/pipeline-project-label.test.ts`.
   - In `Canvas`, call `const scope = useProject();` beside `useNav()`, above the early returns.
   - After `<h2>{p.name}</h2>`, add
     `{pipelineProjectLabel(p.project, scope.projects, scope.icons)}`.
   - Import the function from `../project-avatar`. `useProject` is already imported.
   - Check: add the wiring test, run the same test file, then `npm run typecheck`.

3. **Styles.** File: `src/renderer/pages/pipeline/graph.css`, after `.pc-bar h2`.
   - `.pc-project`: `display: inline-flex`, `align-items: center`, `gap: 6px`, `min-width: 0`,
     `max-width: 260px`, `font-size: 14px`.
   - `.pc-project-name`: `overflow: hidden`, `text-overflow: ellipsis`, `white-space: nowrap`.
   - `.pc-project .proj-icon`: 20px square, `font-size: 9px`, `margin-right: 0`. Leave the shared
     `.proj-icon` at 16px (`test/pipeline-group-heading.test.ts` checks it).
   - Use no new colors.
   - Check: `npx vitest run test/theme-tokens.test.ts test/pipeline-group-heading.test.ts`.

4. **Docs.** Files: `docs/USER-GUIDE.md`, `docs/SPEC.md`.
   - User guide, "### The canvas": the change given in `design.md`.
   - SPEC.md, the **Pipelines** entry that starts "the canvas (`pipeline.live`)": say that the top
     bar names the pipeline's project, from the draft, with `pipelineProjectLabel` in
     `project-avatar.tsx`.
   - Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

5. **Everything together.** No files.
   - Run `npm run typecheck` and `npm test`.
   - In the app, with **All projects** chosen, open a pipeline. Its project shows in **Live** and
     **Edit**, and stays when a box or a line is selected.
   - In **Edit**, with nothing selected, pick another **Project**: the label changes. **Discard**
     puts it back. Do it again with **Save**: it stays.
   - Choose a project in the side menu and open one of its pipelines: the label still shows.
   - Try a long project name in a narrow window: ellipsis, full name on hover, the bar still wraps.
   - Look at it in the light and dark themes.
