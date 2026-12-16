# Intent for #287: Add a project icon to the pipelines page

Agreed from the intent comment on ianlee74/night-shift#287. Nobody answered its open questions, so
the answers below are the spec's defaults (they follow how the existing project label already
behaves and are easy to change in review).

## Summary

On the Pipelines page, show the project's icon in front of each pipeline's name, so you can see at
a glance which project a pipeline belongs to.

## Type and rationale

Feature. The list works as it should. This is a visual improvement that makes it easier to tell
which project a pipeline belongs to.

## Problem or goal

When all projects are shown, each pipeline row has its name followed by a small dim text label
naming its project (`ProjectTag`). That label is easy to miss and comes after the name. The goal is
to put the project's icon in front of the title. Project icons already exist: they are set in
Projects → Settings or with `ns project icon`, and kept in `useProject().icons`. A helper,
`projectAvatarFace`, shows the icon and falls back to the project's initials (and then to the All
projects star, which must not be used here).

## Affected areas

- `src/renderer/pages/home/PipelineRows.tsx`: the rows on both the Pipelines list and Home
  (Overview); the name cell.
- `src/renderer/pages/home/ProjectNote.tsx`: `ProjectTag` / `useProjectLabel`, which decide when
  project info is shown.
- `src/renderer/project-avatar.tsx`: `projectAvatarFace`, reused.
- `src/renderer/pages/home/project-note.css`: a small inline icon style.
- `docs/USER-GUIDE.md`: describe the icon on the pipeline rows.

## Acceptance

- Every pipeline row on the Pipelines page shows a small icon of its project in front of the name
  while all projects are shown.
- A project without an icon shows its initials, in a tile of the same size, so the rows line up.
- The icon has a tooltip and accessible label "Project: <name>".
- Pipelines without a project, and setups with no projects, show no icon and no broken image.
- The state dot, name link, Not reviewed badge and description still work and line up.
- The user guide says what the icon is.

## Open questions and the answers used

1. **Only while all projects are shown, or always?** Only while all projects are shown, the same
   rule as `ProjectTag`. With one project chosen every row belongs to it and the side menu's avatar
   already shows it.
2. **Replace the text `ProjectTag` or sit alongside it?** Alongside. Initials alone are hard to
   read and two projects can share initials; the text label stays after the name.
3. **Also on Home (Overview)?** Yes. The rows are shared and the guide calls them "the same rows
   as Home"; keeping them the same needs no new prop.
4. **Before or after the state dot?** After the state dot, directly before the name.
