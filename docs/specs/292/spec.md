---
issue: 292
type: Feature
risk: low
files_touched:
  - src/shared/pipeline-order.ts
  - src/renderer/project-avatar.tsx
  - src/renderer/pages/home/PipelineRows.tsx
  - src/renderer/pages/home/ProjectNote.tsx
  - src/renderer/pages/home/home.css
  - src/renderer/pages/home/project-note.css
  - test/pipeline-groups.test.ts
  - test/project-row-icon.test.ts
  - test/pipeline-row-counts.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #292: Pipeline list grouping by project

## Goal
While all projects are shown, the pipelines table on Home and on the Pipelines page is grouped by
project. Each project gets a heading row with its icon (or initials), its name and a dim pipeline
count, and its pipelines sit beneath it in name order. Projects are sorted A to Z, and pipelines in
no project come last under **No project**. Pipeline rows no longer carry the project icon or the
project tag.

## Scope
- `PipelineRows` (`src/renderer/pages/home/PipelineRows.tsx`), which draws the table on both Home
  (`Overview.tsx`) and Pipelines (`Pipelines.tsx`). Neither page file changes.
- A pure grouping helper, `groupByProject`, in `src/shared/pipeline-order.ts`, next to
  `byPipelineName` and using the same comparison rules.
- The heading icon. `projectRowIcon(scope, pipeline)` in `src/renderer/project-avatar.tsx` is
  replaced by `projectGroupIcon(project, icons)`, which draws the same `span.proj-icon` tile for a
  known project. `ProjectIcon` in `ProjectNote.tsx` is removed, because nothing else uses it.
- A style for the heading row (`.ov-group`) in `src/renderer/pages/home/home.css`, and an updated
  comment (and vertical alignment, if needed) for `.proj-icon` in
  `src/renderer/pages/home/project-note.css`. The tile now sits in a heading, not before a pipeline's
  name.
- `scripts/site/record-demo.mjs` waits for `data-testid="overview-rows"`. The table keeps that test
  id, so the script doesn't change.
- Docs: `docs/USER-GUIDE.md` (Home → Pipelines bullet, the Pipelines section, Projects → Icon) and
  `docs/SPEC.md` (§9 UI, Home).

## Non-goals
- Collapsing groups, per-project totals (cost, in flight, ...) and Start/Stop for a whole project.
- Clicking a heading does nothing. It does not choose the project in the side menu.
- `ProjectTag` and `useProjectLabel` stay, and so do their other uses: Home's Needs attention,
  Running now and intake rows, Work, the Inspector, and Spend. `.proj-tag` CSS stays.
- No change to `pipeline.overview` or to any host or engine code.
- No change with one project chosen, or with no projects.
- Projects with no pipelines don't get an empty group.

## Behaviour

### When groups show
`grouped = project.id === null && project.projects.length > 0 && some listed row has a project`
(where `project = useProject()` and "has a project" means `project.of(r.id) !== null`). The first
two conditions are today's `useProjectLabel` / `projectRowIcon` rule. The third keeps a lone
**No project** heading from appearing when no pipeline belongs to a project yet.

- `grouped` false: the table is exactly today's flat list in `byPipelineName` order, with no
  heading rows, no icon and no tag.
- `grouped` true: one `<tbody>` per group, in this order:
  1. projects with at least one listed pipeline, sorted by name (`localeCompare` with
     `sensitivity: "base", numeric: true`, the same as `byPipelineName`; the project id breaks ties;
     a blank name sorts by its id);
  2. then, if any listed pipeline has no project, a **No project** group.
- Each `<tbody>` starts with a heading row, then that group's pipeline rows in `byPipelineName`
  order. The rows themselves are today's rows without `<ProjectIcon>` and `<ProjectTag>`.

### `groupByProject`
```ts
export interface ProjectGroup<T> { project: { id: string; name: string } | null; rows: T[] }
export function groupByProject<T extends Named>(rows: T[], projectOf: (id: string) => { id: string; name: string } | null): ProjectGroup<T>[]
```
It is pure. It sorts each group's rows with `byPipelineName` and orders the groups as above, with
the `null` group last. It does not drop empty groups, because none can exist: groups come only from
the rows passed in. It does not decide whether to group. `PipelineRows` makes that call and uses
`[...list].sort(byPipelineName)` for the flat case.

### Heading row
```tsx
<tbody key={g.project?.id ?? "none"}>
  <tr className="ov-group" data-testid={`ov-group-${g.project?.id ?? "none"}`}>
    <th colSpan={8} scope="rowgroup">
      {g.project && projectGroupIcon(g.project, project.icons)}
      <span className="ov-group-name">{g.project ? label(g.project) : "No project"}</span>
      <span className="small dim"> · {n} pipeline{n === 1 ? "" : "s"}</span>
    </th>
  </tr>
  …rows…
</tbody>
```
- `label(p) = p.name.trim() || p.id`.
- `projectGroupIcon(p, icons)` returns
  `<span className="proj-icon" aria-hidden="true">{projectAvatarFace({ id, name: label(p), icons })}</span>`.
  That is the uploaded image, or else the initials of the label, so the All projects star never
  shows. The heading already says the name in text, so the icon is hidden from screen readers and
  has no title.
- The **No project** heading has no icon.
- The heading row is not clickable, has no hover background and has no `ov-row` class, so `usePulse`
  and the row click don't touch it.
- `colSpan={8}` matches the table's eight columns (Pipeline, Last hour, In flight, Needs you, Today,
  Avg cost, Avg run time, actions).

### Everything else unchanged
State dot, name link, Not reviewed badge, description, problems, the last-hour strip, the counts,
the averages with trend arrows, Start/Stop, Pause/Resume, Held, the drain note, the row pulse and
the "No pipelines yet. Make one." empty state all work as they do today.

## Edge cases
- **No projects:** flat list, no headings.
- **One project chosen:** flat list of that project's pipelines (as filtered by `project.has`), no
  headings. The "Showing <project>" line already names it.
- **Projects exist but no pipeline is in one:** flat list, no headings.
- **Every pipeline in projects:** no **No project** group.
- **A project with no pipelines:** no group.
- **Two projects with the same name:** two groups, ordered by id. Each group's icon tells them
  apart.
- **A project with a blank name:** the heading uses its id as the label, and its initials come from
  the id (`projectInitials` takes the first letter of up to two words, so an id like `my-game`
  gives "M").
- **Accents and case** (for example "école" and "Zeta"): "école" sorts before "Zeta", because
  `sensitivity: "base"` ignores accents and case. "Project 2" sorts before "Project 10".
- **A pipeline moves between projects:** `config.changed` reloads the rows and `useProject` updates,
  so the pipeline moves to its new group on the next render.
- **Pulse:** rows keep their `key={r.id}`, so a row's pulse still works when it moves between
  groups.

## Tests
- **New `test/pipeline-groups.test.ts`** (pure, for `groupByProject`):
  - projects come out sorted A to Z, ignoring case and accents ("alpha", "Beta", "école", "Zeta");
    numeric order ("P2" before "P10");
  - rows inside a group are in `byPipelineName` order;
  - pipelines with no project form one `null` group, last;
  - no `null` group when every pipeline has a project;
  - a project none of the rows are in doesn't appear;
  - two projects with the same name stay separate, ordered by id;
  - a blank project name sorts by its id.
- **`test/project-row-icon.test.ts`**, rewritten for `projectGroupIcon`:
  - an uploaded icon renders `class="proj-icon"` with `<img class="proj-avatar-img"`;
  - no icon renders `projectInitials(name)` with no `<img` or `<svg`;
  - a blank name falls back to the id's initials and never the star (`<svg`);
  - it carries `aria-hidden="true"`.
  The cases about scope ("one project chosen", "no projects", "no project") move to the grouping
  decision and are covered by the source check below.
- **`test/pipeline-row-counts.test.ts`**: add a source check that `PipelineRows.tsx` no longer
  contains `<ProjectIcon` or `<ProjectTag`, and does contain `groupByProject`, `ov-group` and
  `project.id === null`.
- `test/user-guide.test.ts` and `test/doc-links.test.ts` still pass after the guide edits.
- `npm run typecheck` and `npm test` pass.
- Manual check in `npm run dev`: Home and Pipelines with all projects shown (headings, order,
  **No project** last), with one project chosen (flat), and with no projects (flat). Row click,
  Start/Stop and Pause still work.

## Risks
- **Low overall.** The change is renderer-only and one component covers both pages.
- **Table semantics and styling:** several `<tbody>` elements and a `<th colSpan>` heading must not
  pick up `.ov-rows th` header styles (12px dim) or the row hover. `.ov-group th` needs its own rule.
- **Lost information on other views:** none. Only the pipeline list drops the tag. Other views keep
  `ProjectTag`.
- **Assumed answers:** all five open questions were answered with defaults (see `intent.md`). If
  the owner wants headings with one project chosen too, or **No project** first, the change is
  small: the `grouped` condition, or the null group's position in `groupByProject`.
- **Typecheck:** `projectGroupIcon` must keep `project-avatar.tsx` free of imports from `./lib.js`
  (see decision 0287). Passing `{ id, name }` and `icons` instead of `ProjectScope` keeps it that
  way.
