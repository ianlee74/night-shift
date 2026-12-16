# Intent for #296: Pipeline lists formatting updates

Agreed from the intent comment on the issue. Its open questions got no answers, so the defaults
below (marked *default*) settle them.

## Summary

Restyle the project heading rows in the grouped pipeline list (Home and Pipelines pages) so they
read as section headers. Give the row its own background colour so it separates one project's
pipelines from the next. Make the project icon and name larger than the pipeline names listed
under them.

## Type and rationale

Feature. The grouping from #292 works as intended; this is a visual improvement to its heading
rows, not a fix for broken behaviour.

## Problem or goal

Both pages draw their list with the shared `PipelineRows` component. While all projects are shown
and at least one pipeline belongs to a project, pipelines are grouped under a `tr.ov-group` heading
per project: the project icon (`projectGroupIcon`), its name (`.ov-group-name`) and a dim
"· N pipelines" count. The heading CSS (`.ov-rows .ov-group th`) uses 13px, weight 600 and no
background, so it is smaller than the pipeline names under it (`.ov-name`, weight 600 at the 14px
default) and looks like just another row.

Goal: a heading row with a distinct background that acts as a band between projects, and a larger
icon and name so projects read as section titles.

## Affected areas

- `src/renderer/pages/home/home.css`: `.ov-rows .ov-group th`, `.ov-group-name`, a group-scoped
  `.proj-icon` size.
- `src/renderer/styles.css`: a new theme token for the band, in the dark, light and
  follow-Windows-light blocks.
- `docs/USER-GUIDE.md`: the pipeline list descriptions (Home and Pipelines).
- `PipelineRows.tsx` and `project-avatar.tsx` need no change: the existing classes are enough hooks.

## Acceptance

- On Home and on Pipelines, in the All projects view, each project heading row has a background
  colour that differs from the pipeline rows and spans the full table width.
- The project name font is clearly larger than the pipeline names; the project icon grows to match.
- Looks right in both themes; the heading row still has no hover effect and opens nothing when
  clicked.
- The "No project" heading gets the same styling.
- The ungrouped view (one project selected) is unchanged.
- Existing `ov-group-*` test ids keep working.

## Open questions, settled by default

- **Colour** (*default*): a new token, `--group-band`, an accent tint clearly apart from the row
  hover colour (`--raised`), plus a thin accent edge on the left that hover never has, so a heading
  never looks like a hovered row. Light and dark values.
- **Sizes** (*default*): name 16px (pipeline names are 14px), icon 24px (from 16px), initials in
  the icon 11px (from 8px).
- **Count** (*default*): "· N pipelines" stays 12px and dim.
