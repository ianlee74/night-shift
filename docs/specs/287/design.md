# Design for #287: project icon on pipeline rows

## Where

The pipeline rows table (`PipelineRows`), shown on **Pipelines** and on **Home**. Only the
**Pipeline** column's name cell changes.

## Row layout

Before (all projects shown):

```
● Triage issues  [Acme]  [Not reviewed]
  Sorts new issues by area
```

After:

```
● [img] Triage issues  [Acme]  [Not reviewed]
  Sorts new issues by area
```

`●` is the state dot, `[img]` the 16×16 project tile, `[Acme]` the existing dim project tag.

## States

| State | Icon |
| --- | --- |
| All projects shown, project has an icon | The project's image, cropped to a 16px rounded square |
| All projects shown, project has no icon | The project's initials (e.g. `AC`) in a 16px tile with a border |
| All projects shown, pipeline in no project | Nothing; the name follows the dot |
| One project chosen in the side menu | Nothing on any row |
| No projects set up | Nothing |

## Labels

- Tooltip and accessible label: **Project: <name>** (the same wording as the existing tag and the
  side-menu avatar).
- No visible text is added; the icon is not focusable and clicking it opens the pipeline's canvas
  like the rest of the row.

## docs/USER-GUIDE.md

In `## Pipelines`, change the row list to include the icon, and add when it shows:

> The Pipelines section lists every pipeline in name order (the same rows as Home: a state dot,
> the project's icon, the name, the description from its info panel, …). While all projects are
> shown, the small icon before a pipeline's name is its project's icon (or its initials when the
> project has none), with the project's name beside the pipeline and on hover; pipelines in no
> project have none. With one project chosen in the side menu the icon is hidden.

Also, in `## Projects` → **Icon**, add "on the pipeline rows in Pipelines and Home while all
projects are shown" to the list of places the icon is shown.
