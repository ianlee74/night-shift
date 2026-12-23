# Intent for #353: List project on pipeline page

This is the intent comment on the issue, with its open questions settled. Nobody had answered them
when this spec was written, so each is settled with the suggestion in the comment or the assessment
notes. The owner can change any of them by reviewing the spec PR.

## Summary

Show which project a pipeline belongs to in the header of the pipeline page (its canvas), so it is
obvious even when the app is showing all projects.

## Type and rationale

Feature. Nothing is broken: the canvas top bar was never built to show the project.

## Problem

With **All projects** chosen in the side menu, open a pipeline. The page header reads only
"Pipelines", and the canvas top bar shows the pipeline's name and state but no project. The project
appears only in the inspector's **Project** field, which is hidden as soon as a box or line is
selected. Pipelines in different projects can have similar names, so it is easy to look at or
change the wrong one.

#287 and #292 (both closed) covered the pipeline lists, not the canvas.

## Acceptance

- With all projects shown, an open pipeline's header names its project without selecting anything
  or opening a menu.
- It shows in both **Live** and **Edit**, and stays visible when a box or line is selected.
- It is the pipeline's own project, not the one chosen in the side menu.
- It is correct after the pipeline moves to another project and is saved.
- A long project name doesn't break the top bar.
- A missing or unknown project is handled without an error or a misleading label.
- The user guide describes it.

## Open questions, settled by default

| Question | Settled as | Why |
| --- | --- | --- |
| Show it always, or only with all projects shown? | Always | A link can open a pipeline from a project other than the chosen one. |
| Name only, or icon and name? | Icon and name | Matches the project headings in the pipeline list. |
| Clickable? | No | The issue doesn't ask for it. |
| With an unsaved project change, show the draft's project or the saved one? | The draft's | The pipeline name beside it already follows the draft. |
