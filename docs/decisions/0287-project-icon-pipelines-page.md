# 0287: Project icon on the pipelines page (#287)

**What was built.** While all projects are shown, each pipeline row (Pipelines and Home share `PipelineRows`) shows its project's icon between the state dot and the name: the uploaded image, or the project's initials when it has none, in a fixed 16px rounded tile. A pure helper `projectRowIcon(scope, pipeline)` in `src/renderer/project-avatar.tsx` returns a `span.proj-icon` (`role="img"`, `aria-label`/`title` "Project: <name>") wrapping `projectAvatarFace`, or `null`. `ProjectIcon` in `ProjectNote.tsx` calls it with `useProject()`. `.proj-icon` style in `project-note.css`. USER-GUIDE: Pipelines section and Projects → Icon. Tests: `test/project-row-icon.test.ts` (six cases).

**Decisions taken** (the intent's open questions went unanswered, so these are assumed defaults for review):
- Show the icon only while all projects are shown, the same rule as `ProjectTag`: with one project chosen every row belongs to it and the side menu's avatar already says so. Also hidden with no projects and for pipelines in no project.
- Keep the text `ProjectTag` beside the name: initials alone are hard to read and two projects can share them.
- Show it on Home too, since the rows are shared; no prop needed.
- Place it after the state dot, directly before the name.
- Return `null` for a project with an empty name and no icon, so `projectAvatarFace`'s last fallback (the All projects star) never appears on a row.
- Same tile size for image and initials so names line up; the icon isn't focusable and a click opens the canvas like the rest of the row.
- `projectRowIcon` takes a local structural `RowIconScope` interface instead of importing `ProjectScope` from `./lib.js` (the plan's choice): that import pulled `lib.ts` into the node tsconfig and failed typecheck.

**Alternatives turned down:**
- Showing the icon always, or replacing the text tag with it.
- A prop to show the icon only on Pipelines (a small follow-up if wanted).
- Putting the icon before the state dot.

**Notes:** `npm run typecheck` and `npm test` pass (1615 passed, 6 skipped). The manual check in the dev app (alignment, hover, click, choosing a project) was not done.
