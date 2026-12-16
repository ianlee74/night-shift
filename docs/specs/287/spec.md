---
issue: 287
type: Feature
risk: low
files_touched:
  - src/renderer/project-avatar.tsx
  - src/renderer/pages/home/ProjectNote.tsx
  - src/renderer/pages/home/PipelineRows.tsx
  - src/renderer/pages/home/project-note.css
  - test/project-row-icon.test.ts
  - docs/USER-GUIDE.md
---

# Spec for #287: Add a project icon to the pipelines page

## Goal

While all projects are shown, each pipeline row on the Pipelines page (and on Home, which shares
the rows) shows a small icon of the pipeline's project in front of its name, so the project can be
told at a glance.

## Scope

- A new pure helper `projectRowIcon(scope, pipeline)` in `src/renderer/project-avatar.tsx` that
  returns the icon element, or `null` when no icon should show.
- A thin `ProjectIcon` component in `src/renderer/pages/home/ProjectNote.tsx` that calls it with
  `useProject()`.
- `PipelineRows` renders `<ProjectIcon pipeline={r.id} />` between the state dot and the name.
- A `.proj-icon` style in `src/renderer/pages/home/project-note.css`.
- One line in `docs/USER-GUIDE.md`.

## Non-goals

- No change to `ProjectTag` or its other uses (Work, Spend, Inspector, Home's other lists). The
  text tag stays on the pipeline rows next to the name.
- No icon when one project is chosen in the side menu.
- No new engine command, no change to how icons are stored, loaded or sized on upload.
- No prop to switch the icon off on Home.

## Behaviour

`projectRowIcon(scope, pipeline)`, where `scope` is
`{ id, projects, icons, of }` from `ProjectScope`:

1. Returns `null` when `scope.id !== null` (one project chosen) or `scope.projects.length === 0`
   (no projects). This is the same condition `useProjectLabel` uses.
2. Looks up `p = scope.of(pipeline)`. Returns `null` when `p` is null, or when `p.name` is empty
   (after trimming) and there is no `scope.icons[p.id]`. This makes sure `projectAvatarFace`'s
   last fallback, the All projects star, is never reached.
3. Otherwise returns:

   ```tsx
   <span className="proj-icon" role="img" aria-label={`Project: ${p.name}`}
         title={`Project: ${p.name}`} data-testid="project-icon" data-project={p.id}>
     {projectAvatarFace({ id: p.id, name: p.name, icons: scope.icons })}
   </span>
   ```

   so it shows the uploaded icon (`<img class="proj-avatar-img" alt="">`) when there is one,
   otherwise the project's initials (`projectInitials`). The wrapper carries the name for
   screen readers and the tooltip; the image stays `alt=""`.

`ProjectIcon({ pipeline })` returns `projectRowIcon(useProject(), pipeline)`.

In `PipelineRows`, the name cell becomes: state dot, `ProjectIcon`, name button, `ProjectTag`,
Not reviewed badge, description, problems line. Clicking the icon does what clicking anywhere else
on the row does (opens the pipeline's canvas); it is not a button and takes no focus.

Style (`.proj-icon`): `display: inline-grid; place-items: center; width: 16px; height: 16px;
border-radius: 4px; margin-right: 6px; vertical-align: -3px; background: var(--raised);
border: 1px solid var(--border); color: var(--dim); font-size: 8px; font-weight: 600;
line-height: 1; overflow: hidden; flex: none; box-sizing: border-box`. `.proj-icon .proj-avatar-img`
overrides the avatar's round crop with `border-radius: inherit`. The tile is the same size with an
image or initials, so names line up down the column. Check that the gap after `.ov-dot` still
looks right; if the dot already has a right margin, keep the icon's left margin at 0.

## Edge cases

- **One project chosen:** no icon (rows are filtered to that project anyway).
- **No projects at all:** no icon, no text tag.
- **Pipeline in no project:** no icon; the name sits right after the dot as today. Rows with and
  without an icon don't line up by name; that is accepted (the same as the text tag today).
- **Project with no icon:** initials (one or two letters) in the 16px tile.
- **Project whose icon is removed or added while the page is open:** `useProject().icons` updates
  and the row re-renders with initials or the image.
- **Project with an empty name and no icon:** no icon (never the star).
- **Long project names:** only the tooltip/label carries the name; the tile size is fixed.
- **Icons are data URLs** from the engine, so there is no network load to fail; a bad data URL
  shows an empty tile with the border, not a broken layout.

## Tests that prove it

New `test/project-row-icon.test.ts` (pure, with `renderToStaticMarkup`, like
`test/all-projects-icon.test.ts`), using a scope built from `ProjectScope` fields:

1. All projects shown, pipeline in project "Acme" with an icon → markup has `class="proj-icon"`,
   `role="img"`, `aria-label="Project: Acme"`, `title="Project: Acme"` and
   `<img class="proj-avatar-img"`.
2. Same without an icon → the initials (`A` / `projectInitials("Acme")`), no `<img`, no `<svg`.
3. One project chosen (`id: "a"`) → `null`.
4. No projects (`projects: []`) → `null`.
5. Pipeline with no project (`of` returns null) → `null`.
6. Project with empty name and no icon → `null` (the star never shows).

Existing tests (`test/all-projects-icon.test.ts`, `test/user-guide.test.ts`,
`test/doc-links.test.ts`) keep passing. `npm run typecheck` and `npm test` pass.

Manual check in the dev app: with two projects (one with an icon, one without) and all projects
shown, open Pipelines and Home: each row shows the image or initials between the dot and the name,
hover shows "Project: <name>", clicking the icon opens the canvas, Start/Pause still work. Choose a
project in the side menu: icons go away.

## Risks

- **Low.** Renderer-only, additive, no data or engine changes.
- Visual: the icon could crowd the name cell or misalign with the state dot; the fixed 16px tile
  and the manual check cover it.
- Home shows the icon too (shared rows); if the owner wants it only on Pipelines, a prop on
  `PipelineRows` is a small follow-up.
- `projectAvatarFace`'s star fallback would be misleading on a row; the guard in step 2 and test 6
  prevent it.
