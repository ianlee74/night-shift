---
issue: 258
type: Feature
risk: low
files_touched:
  - src/renderer/pages/work/PipelineName.tsx
  - src/renderer/pages/work/Inspector.tsx
  - src/renderer/pages/Work.tsx
  - src/renderer/pages/work/work.css
  - test/work-pipeline-name.test.ts
  - docs/USER-GUIDE.md
---

# Spec for #258: Link to pipeline from work item

## Goal

From an item's panel on **Work** (and **Needs you**, which uses the same page), one click on the
pipeline's name opens that pipeline on **Pipelines**, in Live view.

## Scope

- The pipeline name on the item panel's dim line (`wk-where`, `Inspector.tsx` about line 201)
  becomes a `<button className="link">` when the pipeline is known and a way to open it is given.
- A new small component, `PipelineName` in `src/renderer/pages/work/PipelineName.tsx`, renders
  either the button or today's plain `<span className="wk-soft">`. It uses no hooks, so it can be
  rendered in a test with `renderToStaticMarkup` (the repo has no jsdom).
- `Inspector` gets a new optional prop `onOpenPipeline?(id: string): void`, passed through to
  `PipelineName`. `Work.tsx` passes `(id) => nav.go("pipelines", { id })`, using the `nav` it
  already has. `Inspector` itself does not call `useNav()`, so the hook order before its early
  returns (lines 136–149) is untouched.
- A CSS rule in `work.css` so the button sits in the dim line at the line's font size.
- The user guide says the name can be clicked.

## Non-goals

- The branch steps ("at implement (running)") stay plain text. Opening the canvas with a step
  selected would need a new parameter on Pipelines.
- The Work list's **Pipeline** column stays plain text; a row click selects the item.
- No link to an older pipeline version. The link opens the pipeline as it is now; the
  "Pipeline version …" label stays text.
- No way back from Pipelines to the same item (the app has no back history). The user goes back
  with the side menu's **Work**, as today.
- The **Same ref** strip's buttons keep opening other items, not pipelines.
- No change to `Pipelines.tsx`, `nav`, the host or the engine.

## Behaviour

- `PipelineName({ id, pipeline, onOpen })`:
  - `pipeline` known and `onOpen` given: renders
    `<button type="button" className="link wk-pipeline" title="Open pipeline {name}" data-testid="work-pipeline-link">{name}</button>`.
    Clicking it calls `onOpen(id)`.
  - Otherwise: renders `<span className="wk-soft">{pipeline?.name ?? id}</span>`, exactly as
    today.
- `Work.tsx` passes `onOpenPipeline={(id) => nav.go("pipelines", { id })}`. `nav.go` bumps the
  page key, so `Pipelines` mounts fresh, reads `params.id` and opens the canvas. `Canvas` opens in
  Live view because `params.mode` isn't `edit` (`Pipelines.tsx:74`), so no `mode` is passed.
- It works in every stage: the name is rendered the same way whatever the stage is.
- Keyboard: it's a real button in the tab order between **← Back** / ✕ and the item's actions;
  Enter and Space open the pipeline. The Work page's focus handling (rows' roving `tabIndex`,
  focus back to the row on close) is unaffected: it only looks at `button[data-row]` in the list,
  and the new button has no `data-row`.

## Edge cases

- **Pipeline deleted or unknown** (`pipelines.find` gives `undefined`): plain text showing the id,
  as today.
- **Pipeline list still loading** (`pipelines` is `[]`): plain text for a moment, then the button
  once `pipeline.list` returns.
- **Pipeline deleted between render and click:** `config.changed` reloads the list and the name
  turns to text; if the click comes first, Pipelines opens a canvas whose `pipeline.show` fails
  and shows its existing error. No crash.
- **Pipeline in another project than the one chosen:** the canvas opens by id whatever the project
  scope; nothing changes the project choice.
- **Final items** (done, failed, cancelled) and items on an older version: the link still opens
  the current pipeline.
- **Unsaved text in the panel** (an Ask me reply or an approval note): leaving the page drops it,
  the same as clicking any side-menu entry today.
- **Long names:** the button wraps with the line (`.wk-where` is a flex row); no truncation added.

## Tests that prove it

New `test/work-pipeline-name.test.ts` (vitest, `renderToStaticMarkup` and calling the component
function directly, as `test/toggle.test.ts` does):

1. A known pipeline with `onOpen` renders a `<button` with `class="link wk-pipeline"`,
   `data-testid="work-pipeline-link"`, `title="Open pipeline Fix bugs"` and the text "Fix bugs".
2. Calling the returned element's `props.onClick()` calls `onOpen` once with the pipeline's id.
3. An unknown pipeline (`pipeline` undefined) renders `<span class="wk-soft">` with the id and no
   `<button`.
4. A known pipeline without `onOpen` renders the plain span with the name and no `<button`.

`npm run typecheck` and `npm test` pass, including `test/user-guide.test.ts` and
`test/doc-links.test.ts`. By hand (`npm run dev`): open an item on Work, click its pipeline name,
and Pipelines opens on that pipeline in Live view; Tab to the name and press Enter for the same;
an item whose pipeline was deleted shows the name as text.

## Risks

- Low. A renderer-only change to one line of the panel, with no host or engine change.
- A click navigates away and drops anything half-typed in the panel. This is the same as the side
  menu today; not mitigated.
- Styling: `button.link` is accent-coloured, so the name stands out more than the dim line around
  it. This is intended, so users can tell it's clickable; the CSS keeps the font size the same.
