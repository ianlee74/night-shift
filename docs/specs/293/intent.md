# Intent for #293: Stop and pause all

Agreed from the intent comment on the issue. Its open questions had no answers when the spec was
written, so the defaults picked below (marked **Default**) stand until the owner says otherwise.

## Summary

Add two bulk buttons at the top of the pipelines list on the Pipelines page. One stops, the other
pauses, every pipeline the list currently shows. When the app is set to one project, the list (and
so the buttons) covers only that project's pipelines; with all projects shown it covers every
pipeline.

## Type

Feature. Each pipeline can already be stopped or paused from its own row; this adds one click for
all of them.

## Problem

To stop or pause many pipelines today you press Stop or Pause on each row in turn. The list already
filters to the chosen project (`project.has(r.id)` in `PipelineRows`), so the bulk action covers the
same set the user sees.

The header's **Pause all** (`App.tsx`) calls `app.pause`, which holds the whole app or one project
without touching each pipeline's own pause. The new buttons instead call the per-pipeline
`pipeline.stop` and `pipeline.pause` on each listed pipeline.

## Acceptance

- Both buttons appear above the pipelines list on the Pipelines page.
- With a project chosen, only that project's pipelines change; with all projects shown, every
  pipeline changes.
- The stop button stops every running pipeline in view. The pause button pauses every running
  pipeline in view that isn't already paused (or held by `ns run --only`), and skips stopped ones,
  the same rule as the per-row Pause.
- A button is disabled when nothing in view qualifies.
- The rows refresh to show the new states.
- The user guide describes both buttons with their exact labels.

## Open questions and the defaults picked

1. **Start all / Resume all?** **Default:** left out. The buttons don't change into Start/Resume;
   they are only disabled when nothing qualifies. Can follow in a later issue.
2. **Naming next to the header's Pause all?** **Default:** the labels are **Stop all listed** and
   **Pause all listed**, so they read as acting on the list, not the app. Their tooltips name the
   count, and the guide explains how they differ from the header's **Pause all**.
3. **Confirm before Stop all?** **Default:** yes. Stopping holds items where they are and is saved
   in each pipeline, so **Stop all listed** asks first. **Pause all listed** doesn't ask: it only
   drains, and Resume always works.
4. **On Overview too?** **Default:** no. The issue asks for the Pipelines page only. `PipelineRows`
   gets an opt-in prop, which only `Pipelines.tsx` passes.
5. **Per-group buttons once #292 groups the list by project?** **Default:** not in this issue. The
   buttons act on the whole list as shown; per-group buttons can follow from #292.
