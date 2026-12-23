# 0353: List project on pipeline page (#353)

**What was built.** The top bar of a pipeline's canvas names the project the pipeline belongs to, with its icon or initials, right after the pipeline's name. It shows in **Live** and **Edit**, whatever is selected. The label is a new pure function, `pipelineProjectLabel` in `src/renderer/project-avatar.tsx`, used by `Canvas` in `Pipelines.tsx` and styled in `graph.css`. USER-GUIDE and SPEC were updated. Tests: new `pipeline-project-label`.

**Decisions taken** (the first four are the intent's open questions, settled by default; the owner hadn't answered them when the spec was written):
- It always shows, not only with all projects chosen: a link can open a pipeline from a project other than the chosen one. The name can therefore appear twice, here and in the page header.
- Icon and name, to match the project headings in the pipeline list.
- Plain text, not a link or button: the issue doesn't ask for one.
- It follows the unsaved draft, as the pipeline's name beside it does.
- No project shows a dim **No project**. An unknown project shows its id, dim, with "Project not found" on hover.
- A project id shows nothing while the project list is empty, so a raw id never flashes up during loading.
- At most 260px wide, with an ellipsis and the full name on hover, so a long name doesn't break the bar. The icon has `flex: none` (not in the plan) so a long name can't squash it.
- The function takes the projects and icons as arguments and doesn't import `lib.ts`, so tests can import it under `tsconfig.node.json`.

**Alternatives turned down:**
- Reusing `ProjectTag` or `useProjectLabel`: they show nothing when a project is chosen or the pipeline has none.
- `project.of(id)`: it reads the saved pipeline list, so it would lag behind the draft.
- Changing the app's page header: it names the project chosen in the side menu, which is a different thing.
- A new engine call: `useProject()` already has the projects and icons.

**Notes:** typecheck, build and the full test suite passed in the build session. It was **not looked at in the running app**: switching project with **Discard** and **Save**, a long name in a narrow window, and the light and dark themes still need checking by hand.
