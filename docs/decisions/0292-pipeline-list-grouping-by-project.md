# 0292: Pipeline list grouping by project (#292)

**What was built.** The pipelines table (one `PipelineRows` component, shared by Home and Pipelines) is grouped by project while all projects are shown. Each project gets a `<tbody>` that starts with a heading row (`tr.ov-group`, `th colSpan={8} scope="rowgroup"`): its icon or initials, its name, and a dim " · N pipeline(s)". Projects are sorted A to Z, ignoring case and accents, with numbers in natural order. Pipelines are in name order within a group, and pipelines in no project come last under **No project**. Pipeline rows no longer show the project icon or `ProjectTag`. New pure `groupByProject` in `src/shared/pipeline-order.ts` reuses `byPipelineName` rules. `projectGroupIcon(project, icons)` in `project-avatar.tsx` replaces `projectRowIcon`/`RowIconScope`, and `ProjectIcon` is removed. `.ov-group` styles are in `home.css`. USER-GUIDE (Home Pipelines bullet, Pipelines section, Projects → Icon) and SPEC are updated. Tests: `test/pipeline-groups.test.ts`, a rewritten `test/project-row-icon.test.ts`, and a source check in `test/pipeline-row-counts.test.ts`.

**Decisions taken** (no answers were posted on the issue, so these are assumed defaults):
- Group only when all projects are shown, at least one project exists, and at least one listed pipeline is in a project. Otherwise the table is the old flat list, so a lone **No project** heading never appears. With one project chosen, "Showing <project>" already names it.
- Pipelines in no project form a **No project** group, last, with no icon. Projects with no pipelines get no group.
- Headings don't collapse, can't be clicked, show no totals and have no `ov-row` class, so the hover, the row click and `usePulse` don't touch them. Rows keep `key={r.id}`, so a row's pulse survives a move between groups.
- Blank project names sort and show by id. Two projects with the same name stay separate, ordered by id.
- The heading icon is `aria-hidden` with no title, because the name is in the text next to it. It takes `{ id, name }` and `icons`, not `ProjectScope`, so `project-avatar.tsx` still imports nothing from `./lib.js` (see 0287).
- `ProjectTag` stays everywhere else (Work, Spend, Inspector, Home's other lists). Only the pipeline list changed.
- The table keeps `data-testid="overview-rows"` because `scripts/site/record-demo.mjs` waits for it.

**Alternatives turned down:**
- Keeping the inline icon and tag alongside the headings, or showing headings with one project chosen.
- Putting **No project** first, collapsible groups, per-project totals or Start/Stop, and clicking a heading to choose the project.
- Grouping in the host (`pipeline.overview`). It stays renderer-only with a pure, testable helper.

**Notes:** `npm run typecheck` and `npm test` pass (1630 passed, 6 skipped). The row JSX stayed inline in `groups.map` rather than moving into a local `row(r)` function as planned. The app wasn't run, so the headings weren't checked by eye.
