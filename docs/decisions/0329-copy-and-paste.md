# 0329: Copy and paste on the pipeline canvas (#329)

**What was built.** In Edit mode, Ctrl+C / Ctrl+X / Ctrl+V (⌘ on a Mac) copy, cut and paste one box or a selection, in the same pipeline or another one; the multi-box inspector gains **Copy N boxes** (`copy-boxes`) and **Cut N boxes** (`cut-boxes`) and a Mac-aware hint line. A new pure module, `src/renderer/pages/pipeline/clipboard.ts` (`copyIds`, `fragmentOf`, `fragmentText`, `readFragment`, `pasteFragment`), turns the selection into a fragment `{ nightShift: "pipeline-fragment", version: 1, triggers, steps, subpipelines, edges }` and merges it into a draft. `Pipelines.tsx` adds document `copy`/`cut`/`paste` listeners with the Delete key's skip rules (inputs, contenteditable, dialogs) plus a text-selection check, notes via `act.setDone`/`setError`, and selects and scrolls to the pasted boxes. USER-GUIDE (Edit list, Sub-pipelines) and SPEC were updated; `test/canvas-clipboard.test.ts` has 20 tests.

**Decisions taken** (the intent's open questions were unanswered; defaults adopted):
- The system clipboard holds tagged JSON text, so it survives switching pipelines and can be shared; paste acts only on the tag, and a tagged but unusable fragment (or over 500 boxes) gives an error note.
- Only lines with both ends copied come along. Ids stay where free, else get numbered (`implement-2`, then `implement-3`); an Ask me `session` and quoted `visits('id')` follow the new ids when that box was copied.
- Triggers and sub-pipelines can be copied; a sub-pipeline marker brings its frame steps. A pasted sub-pipeline gets a numbered name if taken.
- Placement: keep the original places if free, else go below everything, keeping spacing, snapped to the 10 px grid. Boxes with no x/y count as 0,0 (the spec's rule, not the canvas's default layout).
- Missing connections, tools and functions are pasted as written; the draft check and Save report them. Paste only changes the draft, so **Discard** undoes it. The engine never sees fragments.
- Cut is included; Cut by button removes the boxes only if the clipboard write worked.

**Alternatives turned down:**
- A Duplicate command (Copy then Paste does it); a Paste button (would need `navigator.clipboard.readText` and a permission prompt, while the `paste` event doesn't).
- Copy/Cut buttons in the single-box inspectors; Live-mode copy; copying a lone line; paste at the mouse position; an undo stack.
- Rewriting `source == 'trigger-id'` or ids inside prompts, inputs or code (matches renaming); fixing missing connections in the target; copying pipeline-level settings; any engine or schema change.
- An in-app clipboard (would not survive across windows or be shareable as text).

**Notes:** `npm run typecheck` passed; `npm test` had 1887 passed and 14 failed, all git-environment tests (`project-backup`, `e2e-*`, `git-coauthor`; one a `safe.bareRepository` error), not compared against clean `main`. The by-hand UI checks and the macOS check (whether the shortcut events fire there) were not done.
