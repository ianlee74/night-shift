# Intent for #258: Link to pipeline from work item

Issue: ianlee74/night-shift#258 (Feature). This is the intent comment as agreed. Nobody answered its
open questions, so the defaults below are the spec's choices (the assessment's suggestions), not
the owner's answers.

## Summary

On the Work page, the panel for a selected work item links to the pipeline the item runs in, so
the user can go straight to that pipeline's page.

## Type and rationale

Feature. Nothing is broken: the panel already names the pipeline, but only as plain text. This
adds a way to get from an item to its pipeline.

## Problem or goal

When you look at an item on **Work**, the dim line under its title shows the pipeline name, the
project tag, the pipeline version and each live branch ("at implement (running)"). None of these
can be clicked. To see the pipeline, the user has to go to **Pipelines** and find it by hand. The
app already opens a pipeline by id elsewhere: Overview's "Open pipeline" action and the Assistant
both call `nav.go("pipelines", { id })`. The item has `w.pipeline`, so the link works the same way.
The Pipelines canvas reads only `id` and `mode` when it opens, and opens in Live view unless
`mode` is `edit`.

## Affected areas

- `src/renderer/pages/work/Inspector.tsx`: the `wk-where` line, where the pipeline name is shown.
- `src/renderer/pages/Work.tsx`: passes the Inspector a way to open a pipeline.
- `docs/USER-GUIDE.md`: "An item's page" under "## Work".

## Acceptance

- In the item panel, the pipeline name is a button styled as a link. Clicking it opens
  **Pipelines** on that pipeline, in Live view.
- It works for items in any stage (running, needs you, done, failed, cancelled), not only
  running ones.
- If the pipeline has been deleted or can't be found, the name shows as plain text, not as a
  broken link.
- Keyboard use and the panel's existing focus behaviour keep working.
- The user guide says the pipeline name can be clicked.

## Open questions and the defaults chosen (unanswered)

1. *Should each live branch's step ("at implement") also be clickable and open the canvas with
   that step selected?* **Default: no.** Only the pipeline name is clickable. Opening with a step
   selected would need a new setting on the Pipelines page.
2. *Should the Pipeline column in the Work list link too?* **Default: no.** A row click selects
   the item, and a second click target in the row would fight it.
3. *If the item ran on an older pipeline version, open that version or the current pipeline?*
   **Default: the current pipeline.** There is no way to open a past version on the canvas. The
   version label stays on the line as text.
