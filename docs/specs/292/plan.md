# Plan for #292: Pipeline list grouping by project

1. **Add `groupByProject`.** In `src/shared/pipeline-order.ts`, export `ProjectGroup<T>` and
   `groupByProject(rows, projectOf)` as described in `spec.md`. Bucket the rows by
   `projectOf(r.id)?.id ?? null`. Sort each bucket with `byPipelineName`. Sort the project buckets by
   `label = name.trim() || id` with `localeCompare(…, undefined, { sensitivity: "base", numeric: true })`,
   with the id breaking ties. Put the `null` bucket last. Update the file's header comment.
   Check: `npm run typecheck`.

2. **Test it.** Create `test/pipeline-groups.test.ts` with the cases listed under Tests in
   `spec.md`. Import from `../src/shared/pipeline-order.js`.
   Check: `npx vitest run test/pipeline-groups.test.ts`.

3. **Add the heading icon.** In `src/renderer/project-avatar.tsx`, add
   `projectGroupIcon(project: { id: string; name: string }, icons: Record<string, string>)`. It
   returns `<span className="proj-icon" aria-hidden="true">` wrapping
   `projectAvatarFace({ id, name: name.trim() || id, icons })`. Add no import from `./lib.js`.
   Leave `projectRowIcon` in place for now: `ProjectIcon` still uses it until step 4.
   Check: `npm run typecheck`.

4. **Group the table and remove the row icon.** In `src/renderer/pages/home/PipelineRows.tsx`:
   - remove the `ProjectIcon`/`ProjectTag` import and both elements from the row;
   - import `groupByProject` and `projectGroupIcon`;
   - after building `list` (filtered by `project.has`), compute `grouped` (all projects shown, at
     least one project, and at least one listed row with `project.of(r.id)`);
   - build `groups = grouped ? groupByProject(list, (id) => project.of(id)) : [{ project: null, rows: [...list].sort(byPipelineName) }]`;
   - move the row JSX into a local `row(r)` function. Render one `<tbody>` per group. When
     `grouped`, start each `<tbody>` with the `tr.ov-group` heading row (`th colSpan={8} scope="rowgroup"`,
     icon, `span.ov-group-name`, dim " · N pipeline(s)", `data-testid` `ov-group-<id>` or
     `ov-group-none`). Keep `data-testid="overview-rows"` on the table, because
     `scripts/site/record-demo.mjs` waits for it;
   - update the header comment: groups by project while all projects are shown, no inline icon.
   Then remove the old helper. In `src/renderer/pages/home/ProjectNote.tsx`, delete `ProjectIcon`
   and the `projectRowIcon` import, and leave `ProjectTag` and `useProjectLabel`. In
   `src/renderer/project-avatar.tsx`, delete `projectRowIcon` and `RowIconScope`. Rewrite
   `test/project-row-icon.test.ts` for `projectGroupIcon` (cases in `spec.md`).
   Check: `npm run typecheck`; `npx vitest run test/project-row-icon.test.ts`.

5. **Style the heading.** In `src/renderer/pages/home/home.css`, add `.ov-rows .ov-group th`:
   left-aligned, normal text colour, 13px, weight 600, extra top padding (about 18px) with the
   bottom border kept, and `cursor: default`. Add `.ov-group-name` with `vertical-align: middle`.
   Make sure the `.proj-icon` tile (16px, `margin-right: 6px`) lines up with the name. Leave the
   `.ov-row:hover` rule alone: the heading row doesn't have that class. In
   `src/renderer/pages/home/project-note.css`, change the `.proj-icon` comment to "A project's icon
   or initials in its heading on the pipeline list". Adjust its `vertical-align` only if the tile
   sits off-centre in the heading.
   Check: run `npm run dev` and look at Home and Pipelines with all projects shown, with one project
   chosen, and with no projects.

6. **Add the source check.** In `test/pipeline-row-counts.test.ts`, add a case to the
   `PipelineRows` describe: the source has no `<ProjectIcon` or `<ProjectTag`, and does contain
   `groupByProject`, `ov-group` and `project.id === null`.
   Check: `npx vitest run test/pipeline-row-counts.test.ts`.

7. **Update the docs.** Use the wording in `design.md`:
   - `docs/USER-GUIDE.md`: the Home **Pipelines** bullet (around line 258), the Pipelines section
     (around lines 455-456), and Projects → **Icon** (around line 2566).
   - `docs/SPEC.md` §9 UI, the **Home** bullet (around line 1177): rows are grouped by project with
     `groupByProject` while all projects are shown.
   Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

8. **Full check and commit.** Run `npm run typecheck` and `npm test`, and fix anything that fails.
   Commit with a message like "Group the pipelines list by project (#292)".
