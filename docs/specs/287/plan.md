# Plan for #287

1. **Helper.** In `src/renderer/project-avatar.tsx`, add
   `projectRowIcon(scope: Pick<ProjectScope, "id" | "projects" | "icons" | "of">, pipeline)`
   as in the spec's Behaviour (import the `ProjectScope` type from `./lib.js`, type-only so the
   test doesn't pull React context in). Return `null` for one project chosen, no projects, no
   project, or empty name with no icon; otherwise the `span.proj-icon` wrapping
   `projectAvatarFace({ id, name, icons })`.
   Check: `npm run typecheck`.

2. **Test.** Add `test/project-row-icon.test.ts` with the six cases from the spec, rendering with
   `renderToStaticMarkup` like `test/all-projects-icon.test.ts`.
   Check: `npx vitest run test/project-row-icon.test.ts test/all-projects-icon.test.ts`.

3. **Component.** In `src/renderer/pages/home/ProjectNote.tsx`, export
   `ProjectIcon({ pipeline })` returning `projectRowIcon(useProject(), pipeline)`.
   Check: `npm run typecheck`.

4. **Rows.** In `src/renderer/pages/home/PipelineRows.tsx`, import `ProjectIcon` beside
   `ProjectTag` and render `<ProjectIcon pipeline={r.id} />` after the `ov-dot` span and before
   the `ov-name` button. Update the file's header comment to mention the project icon.
   Check: `npm run typecheck`.

5. **Style.** In `src/renderer/pages/home/project-note.css`, add `.proj-icon` (16px rounded tile,
   inline-grid, centred initials at 8px, border and raised background) and
   `.proj-icon .proj-avatar-img { border-radius: inherit; }`.
   Check: dev app, Pipelines and Home with all projects shown: tiles line up, image and initials
   rows look the same size, the dot/icon/name spacing is even; choose a project: no icons.

6. **Guide.** In `docs/USER-GUIDE.md` `## Pipelines`, add the project icon to the list of what a
   row shows, and add a sentence (see design.md) on when it appears.
   Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

7. **Finish.** `npm run typecheck` and `npm test`; commit.
