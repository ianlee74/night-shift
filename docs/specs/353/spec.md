---
issue: 353
type: Feature
risk: low
files_touched:
  - src/renderer/project-avatar.tsx
  - src/renderer/pages/Pipelines.tsx
  - src/renderer/pages/pipeline/graph.css
  - test/pipeline-project-label.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #353: List project on pipeline page

## Goal

The top bar of a pipeline's canvas always names the project the pipeline belongs to, with the
project's icon, right after the pipeline's name.

## Scope

1. **Label** (`src/renderer/project-avatar.tsx`): a new pure function
   `pipelineProjectLabel(projectId, projects, icons)` that returns the label's JSX, or `null` when
   there is nothing safe to show. It reuses `projectGroupIcon`.
2. **Canvas** (`src/renderer/pages/Pipelines.tsx`, `Canvas`): render the label in `.pc-bar`
   between `<h2>{p.name}</h2>` and the `canvas-state` span.
3. **Styles** (`src/renderer/pages/pipeline/graph.css`): the label's size, spacing and ellipsis.
4. **Docs:** "The canvas" in `docs/USER-GUIDE.md`, and the **Pipelines** entry in `docs/SPEC.md`.

## Non-goals

- No change to the app's page header (`header-project` in `App.tsx`). It names the project chosen
  in the side menu, which is a different thing.
- The label isn't a link or a button, and can't be used to change the project.
- No change to the inspector's **Project** field, the pipeline lists, `ProjectTag` or
  `useProjectLabel`. Those two are not reused: they show nothing when a project is chosen or the
  pipeline has none.
- No engine change and no new call. `useProject()` already has the projects and icons.

## Behaviour

`Canvas` calls `useProject()` with its other hooks, above the early returns for an error and
loading, and passes `p.project`, `projects` and `icons` to the function. `p` is
`draft ?? saved.data`, as for the name.

| Case | Label | `title` |
| --- | --- | --- |
| The project is in `projects` | Icon (or initials) and its name; its id when the name is blank | `Project: <name or id>` |
| The pipeline has no project (undefined or empty) | **No project**, dim, no icon | `This pipeline isn't in a project` |
| A project id that isn't in a non-empty `projects` | The id, dim, no icon | `Project not found: <id>` |
| A project id while `projects` is empty (still loading, or it couldn't be read) | Nothing | |

- The wrapper has `data-testid="canvas-project"` in every case that shows something.
- It shows in **Live** and **Edit**, whatever is selected, and whichever project is chosen in the
  side menu.
- It follows the draft. Picking another **Project** in the inspector changes it at once,
  **Discard** puts it back, and **Save** keeps it.
- Don't use `project.of(id)`: it reads the saved pipeline list, so it would lag behind the draft.
- Renaming a project or changing its icon updates the label, because the project scope reloads on
  `config.changed`.

## Edge cases

- **Long names:** the label is at most 260px wide; the name is cut with an ellipsis and the `title`
  has all of it. The bar wraps as it does today.
- **Loading:** while the project list is empty, a known id shows nothing, so neither a raw id nor
  "No project" flashes up. A pipeline with no project doesn't depend on the list.
- **Screen readers:** the icon is `aria-hidden`; the name is plain text.

## Tests

New `test/pipeline-project-label.test.ts`, with `renderToStaticMarkup` as in
`test/project-row-icon.test.ts`:

- a known project shows its name, its icon and the `Project: …` title;
- a known project without an icon shows its initials;
- a blank name falls back to the id;
- `undefined` and `""` show **No project** without a `proj-icon`, also when `projects` is empty;
- an unknown id shows the id and the "Project not found" title, not "No project";
- an id with an empty `projects` returns `null`;
- wiring, reading the source as `test/pipeline-bulk.test.ts` does: `Pipelines.tsx` passes
  `p.project` to `pipelineProjectLabel`, after `<h2>{p.name}</h2>` and before `canvas-state`.

`npm run typecheck` and `npm test` pass, `test/user-guide.test.ts` and `test/doc-links.test.ts`
included. `plan.md` step 5 lists the manual check in the app, which covers the draft, the wrapping
and the themes.

## Risks

- **Low overall:** renderer-only, read-only display.
- **Hook order:** `useProject()` must sit above `Canvas`'s early returns, or React fails when the
  pipeline finishes loading.
- **A crowded top bar:** one more item makes it wrap a little sooner on narrow windows. The maximum
  width limits this.
- **The name twice:** with a project chosen, the page header and the canvas both show it. That is
  accepted, because the two can differ when a link opens a pipeline from another project.
- **Settled by default:** the four open questions had no answers from the owner (see `intent.md`).
