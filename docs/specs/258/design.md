# Design for #258: Link to pipeline from work item

## Where

**Work** (and **Needs you**) → select an item → the item panel → the dim line under the title:

```
Fix bugs  [Night Shift]  · Pipeline version 4  · 6m so far  · at implement (running)
^^^^^^^^
clickable (link style)
```

## States

| State | What shows |
| --- | --- |
| Pipeline found | The pipeline's name as a link-style button (accent colour, underline on hover, focus ring on Tab). Tooltip: **Open pipeline Fix bugs**. |
| Pipeline deleted or not found | The pipeline id as dim plain text, as today. Not clickable. |
| Pipeline list still loading | Plain text for a moment, then the button. |
| Any stage (running, needs you, done, failed, cancelled) | The same button. |

Clicking the button, or pressing Enter or Space on it, opens **Pipelines** on that pipeline's
canvas in **Live** view. It opens the pipeline as it is now, even when the item ran on an older
version. Everything else on the line (project tag, "Pipeline version …", time, "at <step>
(<status>)") stays plain text. The Work list's **Pipeline** column doesn't change.

Labels: the visible text is the pipeline's name. The tooltip (`title`) is
"Open pipeline <name>", matching the wording of Overview's **Open pipeline** action. Test id:
`work-pipeline-link`.

## Change in docs/USER-GUIDE.md

In "An item's page" under "## Work", the sentence

> A dim line under it names its pipeline and project, the time it has been in its stage ("6m so
> far", or "waiting on you") and where each live branch is ("at implement (running)").

becomes

> A dim line under it names its pipeline and project, the time it has been in its stage ("6m so
> far", or "waiting on you") and where each live branch is ("at implement (running)"). Click the
> pipeline's name to open that pipeline on **Pipelines**, in Live view (as it is now, even if the
> item started on an older version). If the pipeline has been deleted, its name is plain text.

No other guide section changes.
