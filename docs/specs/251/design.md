# Design for #251: Pipeline list sorting

No new screens, controls or labels. The only visible change is the order of rows in the existing
pipeline table.

## Screens and states

- **Home** (Overview view), the pipelines table (`data-testid="overview-rows"`): rows A→Z by name,
  case ignored, numbers in natural order. Columns, buttons and labels unchanged: **Pipeline**,
  **Last hour**, **In flight**, **Needs you**, **Today**, **Avg cost**, **Avg run time**,
  **Start**/**Stop**, **Pause**/**Resume**.
- **Pipelines** list: the same table, same order, with **New pipeline** at the top right as now.
- **Project selected:** only that project's pipelines, in name order.
- **All projects:** every pipeline in one A→Z list, no project grouping; each row keeps its project
  tag.
- **Empty:** "No pipelines yet. Make one." unchanged.
- **Live changes:** starting, stopping, pausing or resuming a pipeline, and new runs or needs, don't
  move rows. Renaming a pipeline moves its row on the next reload (`config.changed`).

## docs/USER-GUIDE.md changes

- `## Home`, the **Pipelines** bullet: begin "one row per pipeline, in name order (A to Z, case
  ignored): a dot …".
- `## Pipelines`, first paragraph: "The Pipelines section lists every pipeline in name order (the
  same rows as Home: …)".
