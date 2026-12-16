# Intent for #292: Pipeline list grouping by project

Taken from the intent comment on the issue. Nobody answered its open questions, so the answers
below are assumed defaults, marked **(assumed)**, for the owner to confirm when reviewing the spec.

## Summary
On Home and on the Pipelines page, group the pipeline list by project instead of showing each
row's project icon and name tag inline. Sort the projects alphabetically, each with a heading row
above its pipelines.

## Type and rationale
Feature. Since #287 each row shows its project's icon and a `ProjectTag` beside the name, and that
works as designed. This request changes the layout so the list is easier to scan.

## Problem or goal
When all projects are shown, `PipelineRows` draws one flat list sorted by pipeline name
(`byPipelineName`). Each row has a `ProjectIcon` before the name and a `ProjectTag` after it. With
many projects, you have to read every row to tell them apart. The goal:
- Remove the inline project icon and tag from each pipeline row.
- Show one group per project, sorted A to Z. The group heading shows the project's icon (or
  initials) and its name.
- Inside a group, keep the current name order (`byPipelineName`).
- Home and Pipelines both use `PipelineRows`, so one change covers both pages.

## Acceptance
- With all projects shown and at least one project, pipelines appear under project headings sorted
  by project name, ignoring case and accents as `byPipelineName` does.
- Pipeline rows no longer show the project icon or the project tag.
- Inside each group, pipelines stay in name order. The state dot, stats, Start/Stop and
  Pause/Resume work as before.
- Home and Pipelines show the same thing.
- The user guide and SPEC describe grouping, not the inline icon. `npm run typecheck` and
  `npm test` pass.

## Open questions and the answers used
1. **Pipelines with no project:** they go in a **No project** group, last. **(assumed)**
2. **One project chosen in the side menu, or no projects at all:** keep today's flat list with no
   headings. This is the rule that hides the inline icon and tag today, and with one project chosen
   the "Showing <project>" line already names it. The flat list is also used when projects exist
   but no listed pipeline belongs to one. **(assumed)**
3. **Collapsible groups, counts or totals in the heading:** groups don't collapse and the heading
   shows no totals. It shows only a small dim pipeline count, such as "3 pipelines". **(assumed)**
4. **Projects with no pipelines:** they don't appear. **(assumed)**
5. **Other places that show `ProjectTag` (Work, Spend, Home's Needs attention and Running now,
   the Inspector):** they stay as they are. Only the pipeline list changes. **(assumed)**
