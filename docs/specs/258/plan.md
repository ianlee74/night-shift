# Plan for #258: Link to pipeline from work item

1. **Add the `PipelineName` component.** Create `src/renderer/pages/work/PipelineName.tsx`
   exporting `PipelineName({ id, pipeline, onOpen }: { id: string; pipeline?: PipelineLite; onOpen?(id: string): void })`.
   It uses no hooks. With `pipeline` and `onOpen` it returns a
   `<button type="button" className="link wk-pipeline">` with title "Open pipeline <name>",
   `data-testid="work-pipeline-link"`, the name as its text and `onClick={() => onOpen(id)}`;
   otherwise `<span className="wk-soft">{pipeline?.name ?? id}</span>`. Import the
   `PipelineLite` type from `./types` the same way `Inspector.tsx` does. *Check:*
   `npm run typecheck`.

2. **Test it.** Create `test/work-pipeline-name.test.ts` with the four cases in spec.md (button
   markup, `onClick` calls `onOpen` with the id, unknown pipeline gives the span with the id,
   no `onOpen` gives the span with the name). Use `createElement` + `renderToStaticMarkup`, and
   call `PipelineName({...})` directly to get the element and fire `props.onClick()`.
   *Check:* `npx vitest run test/work-pipeline-name.test.ts`.

3. **Use it in the Inspector.** In `src/renderer/pages/work/Inspector.tsx`, add the optional prop
   `onOpenPipeline?(id: string): void` (with a one-line doc comment) and replace
   `<span className="wk-soft">{pipeline?.name ?? w.pipeline}</span>` on the `wk-where` line with
   `<PipelineName id={w.pipeline} pipeline={pipeline} onOpen={onOpenPipeline} />`. Don't add any
   hook. *Check:* `npm run typecheck`.

4. **Wire it in Work.** In `src/renderer/pages/Work.tsx`, pass
   `onOpenPipeline={(id) => nav.go("pipelines", { id })}` to `<Inspector>` (about line 364).
   *Check:* `npm run typecheck`; by hand with `npm run dev`, the name opens the pipeline in Live
   view, from both **Work** and **Needs you**.

5. **Style it.** In `src/renderer/pages/work/work.css`, next to `.wk-where`, add
   `.wk-where button.link { font: inherit; }` so the button keeps the dim line's small size
   (colour stays the link accent). *Check:* by hand, the line keeps its height and spacing, and
   the focus ring shows on Tab.

6. **Update the guide.** In `docs/USER-GUIDE.md`, "An item's page" under "## Work" (about lines
   275–278), change the sentence about the dim line as given in design.md. *Check:*
   `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

7. **Check everything.** Run `npm run typecheck` and `npm test`; fix any failure. Commit.
