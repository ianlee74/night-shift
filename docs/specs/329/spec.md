---
issue: 329
type: Feature
risk: medium
files_touched:
  - src/renderer/pages/pipeline/clipboard.ts
  - src/renderer/pages/Pipelines.tsx
  - test/canvas-clipboard.test.ts
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #329: Add copy and paste support

## Goal

In the pipeline editor's Edit mode, the user can copy one box or several (steps, triggers,
sub-pipelines) with the lines between them, and paste them into the same pipeline or another one.
The pasted boxes get fresh ids, land where they don't cover anything, and are selected so they can
be dragged together. Cut is included. Everything goes through the system clipboard as tagged JSON
text, so it works across pipelines and can be shared.

The intent's open questions were not answered. The defaults chosen are listed in
[intent.md](intent.md) under **Decisions** and used below.

## Scope

1. A new pure module, `src/renderer/pages/pipeline/clipboard.ts` (no React, no DOM), with:
   - `copyIds(p, ids)`: the selection widened to whole sub-pipelines;
   - `fragmentOf(p, ids)`: the fragment for those ids;
   - `fragmentText(fragment)` and `readFragment(text)`: to and from clipboard text;
   - `pasteFragment(target, fragment)`: the merged pipeline and the new ids.
2. `Pipelines.tsx`:
   - document-level `copy`, `cut` and `paste` listeners, following the Delete-key rules;
   - **Copy N boxes** and **Cut N boxes** buttons in the multi-box inspector, with a short note
     after a copy or paste;
   - after a paste: select the new boxes and scroll the first one into view.
3. Docs: `docs/USER-GUIDE.md` (Edit list, Sub-pipelines) and `docs/SPEC.md` (the fragment format,
   briefly, where the editor is described).

## Non-goals

- No Duplicate command. Copy then Paste does the same in two keys.
- No Paste button. Paste is Ctrl+V / ⌘V only, because the `paste` event reads the clipboard without
  a permission prompt, and a button would need `navigator.clipboard.readText`.
- No Copy or Cut buttons in the single-box inspectors (step, trigger, sub-pipeline). The shortcuts
  work for one box, and the guide says so.
- No copy or paste in Live mode, and none for a selected line on its own.
- No paste at the mouse position.
- No rewriting of `source == 'trigger-id'` in rules, or of ids inside prompts, inputs or code. This
  matches what renaming does today.
- No fixing of missing connections, tools, functions or fields in the target. The existing check
  reports them.
- No change to the engine, the pipeline schema, `pipeline.check` or `pipeline.put`.
- No undo stack. **Discard** drops the whole draft, as it does for every other edit.

## Behaviour

### What is copied

- `copyIds(p, ids)` returns the ids in canvas order (triggers, steps, then sub-pipelines), with no
  duplicates and with unknown ids left out. Each selected sub-pipeline adds its frame members
  (`frameIds`).
- `fragmentOf(p, ids)` returns:

  ```ts
  interface Fragment {
    nightShift: "pipeline-fragment";
    version: 1;
    triggers: Trigger[];
    steps: Step[];
    subpipelines: Subpipeline[];
    edges: Edge[];
  }
  ```

  - Every box is copied whole (`structuredClone`), unknown keys included.
  - Each sub-pipeline gets its color written out (`color: subColor(p, id)`), so it keeps the color
    it showed even where its place in the list differs.
  - `edges` holds only the lines whose `from` and `to` are both among the copied ids. Lines into a
    sub-pipeline that wasn't copied, and lines to or from any box left out, are dropped.
  - It does not include the pipeline's id, name, project, retries or requirements.
- `fragmentText(f)` is `JSON.stringify(f, null, 2)`.

### Reading the clipboard

- `readFragment(text)` returns `null` when the text isn't JSON or has no
  `nightShift: "pipeline-fragment"`. Such text is ordinary text, and paste ignores it.
- It returns `"bad"` when the tag is there but the rest isn't usable:
  - `version` isn't 1;
  - any of the four lists is missing or not an array;
  - a box has no string `id` matching `^[a-z0-9][a-z0-9-]{0,62}$`;
  - a step has no string `name` or no known `kind`;
  - a trigger's `kind` isn't connector, schedule or ai;
  - a sub-pipeline has no string `name`;
  - an edge's `from` or `to` isn't a string;
  - there are no boxes;
  - there are more than 500 boxes;
  - two boxes share an id.
- Otherwise it returns the `Fragment`. Edges whose ends aren't in the fragment are dropped, and
  nothing else is changed.

### Pasting

`pasteFragment(target, f)` returns `{ pipeline, ids }`. It does not change `target`.

- **New ids:**
  - Each box keeps its id if the target doesn't have it. Otherwise it gets
    `freshId(target', base)`, where `base` is the id with any trailing `-<digits>` removed, so
    `implement-2` becomes `implement-3`, not `implement-2-2`.
  - `target'` is the target plus the ids already given out in this paste, so two pasted boxes never
    get the same id.
  - Ids are given out in fragment order: triggers, steps, then sub-pipelines.
- **References rewritten** through the old → new map, for copied boxes only:
  - every edge's `from` and `to`;
  - a step's `session`, when it names a copied step;
  - in every `rules[].if` of a pasted step, `visits('old')` and `visits("old")` become
    `visits('new')` / `visits("new")`, keeping the quote mark. It is an exact match on the quoted
    id, so `visits('old-2')` is not touched when only `old` was renamed.
  - References to boxes that weren't copied are left as they are.
- **Sub-pipeline names:** a pasted sub-pipeline whose name the target already uses (ignoring case)
  gets `<name> 2`, `<name> 3` and so on, as **Sub-pipeline** does when added from the Add panel.
  Step and trigger names are kept.
- **Placement:**
  - The fragment's boxes are laid out with `boxes()` (from `boxes.ts`) so their heights are known.
  - If none of them overlaps a target box (the same any-overlap test as `boxesIn`, with a 20 px
    margin), they keep their `x`/`y`.
  - Otherwise every pasted box moves by the same step. The fragment's top-left corner goes to `x` =
    the fragment's smallest `x`, and `y` = `snap(lowest bottom edge of the target's boxes + 40)`.
    That is the same "below the others" rule `free()` uses for new boxes.
  - Boxes with no `x`/`y` count as 0,0. All results are snapped to the 10 px grid (`snap`).
- **Merging:** the triggers, steps and sub-pipelines are appended after the target's own, and the
  rewritten edges after its edges. A line identical to one already there (same `from`, `output`,
  `to`) is not added twice. Nothing in the target changes.
- `ids` are the new ids, in fragment order.

### In the editor (`Pipelines.tsx`)

- **When the keys act:** one `useEffect` adds `copy`, `cut` and `paste` listeners on `document`. A
  listener does nothing, and leaves the event alone, unless all of these hold:
  - the canvas is in Edit mode;
  - no modal is open (`modal` is null and no `upgrading`);
  - the pipeline has loaded;
  - `ev.defaultPrevented` is false;
  - the event's target is not inside `input, textarea, select, [contenteditable], [role=dialog],
    [role=menu], dialog, .modal`. This is the Delete key's list, so text copy and paste in fields,
    the Assistant and dialogs work as before.
- **Copy (Ctrl+C / ⌘C):**
  - Also does nothing when the selection is empty or a line, or when the page has a text selection
    (`getSelection()` not collapsed). That way, selecting and copying text from the inspector still
    copies the text.
  - Otherwise: `ev.preventDefault()`, then `ev.clipboardData.setData("text/plain",
    fragmentText(fragmentOf(p, copyIds(p, selIds(sel)))))`.
  - The note reads **Copied 1 box.** or **Copied N boxes.**, counting the widened set.
- **Cut (Ctrl+X / ⌘X):** the same as Copy, then
  `update((g) => withoutBoxes(g, copyIds(g, selIds(sel))))` and `setSel(null)`. The note reads
  **Cut N boxes. Paste puts them back; Discard undoes it.** (or **Cut 1 box. …**).
- **Paste (Ctrl+V / ⌘V):**
  - Reads `ev.clipboardData.getData("text/plain")` and calls `readFragment`.
  - `null`: nothing happens, and the event isn't prevented.
  - `"bad"`: `ev.preventDefault()` and an error: **That isn't a pipeline piece Night Shift can
    paste.**
  - A fragment: `ev.preventDefault()`, then `const r = pasteFragment(p, f)`, `setDraft(r.pipeline)`
    and `setSel(selOf(r.ids, kindOf))`. Then, in a `requestAnimationFrame`, it scrolls
    `[data-testid="node-<first id>"]` into view (`block: "nearest", inline: "nearest"`). The note
    reads **Pasted N boxes.** (or **Pasted 1 box.**). Problems the paste causes show in the draft
    check's problems list, as for any edit.
  - The selection-cleanup effect leaves the new selection alone, because the ids exist in the new
    draft.
- **Buttons:** the multi-box inspector (`data-testid="multi-inspector"`), in Edit mode, shows
  before **Delete N boxes**:
  - **Copy N boxes** (`data-testid="copy-boxes"`, title "Copy them, with the lines between them,
    to paste here or in another pipeline (Ctrl+V)"). It writes the same text with `copy()` from
    `lib.ts` and shows the same note. If `copy()` returns false, it shows the error **Couldn't
    reach the clipboard.**
  - **Cut N boxes** (`data-testid="cut-boxes"`, title "Copy them, then take them out of the
    draft"). It copies, and only when that worked, removes them as Cut does.
  - N is the size of the selection (as on **Delete N boxes**), not the widened set.
  - The hint line becomes: "Drag any of them to move them all. Shift-click a box to add or take it
    out. Ctrl+C copies them and Ctrl+V pastes, here or in another pipeline." On a Mac it shows ⌘C and
    ⌘V, taken from `navigator.platform` / `userAgent` containing "Mac".
- **Notes:** they use the page's existing `act.setDone` / `act.setError`, shown where Save's
  "Saved." shows.
- **The draft:** paste and cut only call `setDraft` / `update`. **Discard** drops them and **Save**
  checks them like any edit. The draft check (`pipeline.check`, 300 ms after a change) shows any
  problems in the problems list and flags the boxes.

## Edge cases

- **Text field focused:** Ctrl+C/X/V act on the text, as now.
- **Page text selected:** for example, part of the inspector's box list. Copy copies that text.
- **Nothing selected:** Copy and Cut do nothing. Paste still pastes a fragment.
- **A line selected:** Copy and Cut do nothing. Paste still works.
- **Clipboard holds ordinary text:** Ctrl+V on the canvas does nothing.
- **Live mode:** nothing happens. Switch to Edit to paste.
- **Pasting twice:** the first paste goes below everything. The second sees the first and goes
  below it. Ids count on: `implement-2`, then `implement-3`.
- **Pasting into another pipeline with free ids and space:** the ids and places are exactly as
  copied, so the shape is identical.
- **A copied step's line into a sub-pipeline that wasn't copied:** the line is dropped, so that
  output is unwired in the paste. For an `error` output this means Needs you, as for any unwired
  output.
- **Copying a sub-pipeline marker alone:** its frame steps come too, with the lines from the marker
  and between them. Lines from outside into the marker do not come.
- **A step in a sub-pipeline's frame copied without its marker:** it is pasted as a plain step, and
  the line from the marker isn't copied.
- **An Ask me step whose `session` names a step that wasn't copied:** it keeps the old id. In
  another pipeline the check reports it if no step has that id.
- **`visits('x')` naming a step that wasn't copied:** unchanged. In the same pipeline it still
  counts the original step, which the guide says.
- **A trigger copied into the same pipeline:** it becomes a second trigger with a new id, watching
  the same thing. The guide warns that both will take in the same items unless one is changed.
- **Connections, tools, functions, presets or models the target's project doesn't have:** pasted as
  written. The draft check and Save report what's wrong, as for an imported file.
- **Pipeline-level things a step uses** (retries, Most items at once, requirements): not copied.
  The target's own apply.
- **A fragment pasted into an older or newer Night Shift:** version 1 is the only one read. Unknown
  keys on boxes are kept, so the check decides.
- **Very large fragment (over 500 boxes):** refused with the error above.
- **Clipboard blocked for the buttons** (`copy()` returns false): an error note, and Cut leaves the
  boxes in place.

## Tests that prove it

`test/canvas-clipboard.test.ts` imports only `clipboard.ts` (and `types.ts` for fixtures):

- **Three linked steps:** a pipeline with trigger `t` → `a` → `b` → `c`, plus `c` → `d`.
  Copying `[a, b, c]` gives 3 steps and the 2 lines a→b and b→c, with no line from `t` or to `d`.
- **Paste into the same pipeline:**
  - the result has 3 new steps `a-2`, `b-2`, `c-2` (no clash with any id);
  - the lines `a-2`→`b-2` and `b-2`→`c-2` keep their outputs;
  - no new line touches `t`, `d` or the originals;
  - the originals are unchanged;
  - `ids` is `[a-2, b-2, c-2]`.
- **Ids:** `implement-2` pasted where `implement`, `implement-2` exist becomes `implement-3`. Two
  pasted boxes that would both get the same fresh id get different ones.
- **Paste into another pipeline** with no clashes and an empty canvas: the ids and `x`/`y` are kept.
- **Placement:**
  - when the fragment overlaps the target, every pasted box is below the target's lowest box
    bottom + 40, snapped to 10;
  - the pasted boxes' spacing relative to each other is unchanged.
- **References:**
  - an Ask me step with `session: "build"` copied with `build` gets the new id;
  - one copied without `build` keeps `"build"`;
  - `visits('build') < 3` becomes `visits('build-2') < 3`;
  - `visits("build")` keeps its double quotes;
  - `visits('build-x')` is unchanged.
- **Sub-pipelines:**
  - `copyIds` of a marker includes its `subMembers`;
  - pasting into a pipeline that has a sub-pipeline of the same name gives `<name> 2`;
  - the pasted marker has an explicit color equal to `subColor` in the source;
  - a step's line into a sub-pipeline that wasn't copied is not in the fragment.
- **Triggers:** a copied trigger with a line to a copied step is pasted with a new id and the line.
- **Clipboard text:**
  - `readFragment(fragmentText(f))` deep-equals `f`;
  - `readFragment("hello")` and `readFragment('{"a":1}')` are `null`;
  - a tagged fragment with `version: 2`, a bad id, duplicate ids, no boxes, or 501 boxes is `"bad"`;
  - an edge pointing outside the fragment is dropped on read.
- **Pure:** `pasteFragment` doesn't mutate the target or the fragment (deep-equal before and after).
- **Round trip with deletion:** `withoutBoxes(target, copyIds(...))` followed by `pasteFragment`
  of the copied fragment gives back the same steps, triggers, sub-pipelines and edges, as sets.
  This proves Cut then Paste puts things back.

By hand, in the app (the page needs the DOM and `GraphCanvas`, which the existing tests don't
render):

- In Edit mode, select three linked steps, press Ctrl+C, then Ctrl+V. Three copies appear below,
  selected. Drag moves them together. **Discard** removes them.
- Open another pipeline, switch to Edit, press Ctrl+V. The boxes appear, and any missing
  connection shows in the problems list. **Save** behaves as for any draft with problems.
- In a step's **Name** field, Ctrl+C / Ctrl+V copy and paste text and paste no boxes. The same goes
  for the Assistant's text box and the File… dialog.
- Select several boxes and press **Cut N boxes**. They go. Ctrl+V brings them back.
- In Live mode, Ctrl+V does nothing.
- Paste the clipboard text into a text editor: it is readable JSON with the tag.

`test/user-guide.test.ts` and `test/doc-links.test.ts` pass with the guide changes. `npm run
typecheck` and `npm test` pass.

## Risks

- **Copy events without a text selection:** Chromium fires `copy`/`cut`/`paste` on the document
  for Ctrl+C/X/V even when nothing is selected, and Electron's default Edit menu roles do the same
  on macOS. The app sets no menu of its own. If a platform doesn't fire the event, the shortcut
  silently does nothing.
  - Mitigation: check on Windows and macOS by hand.
  - Fallback, if needed: a `keydown` handler for Ctrl/⌘+C/X that writes with `copy()`, with the
    same target rules. Paste must stay on the `paste` event, to avoid `readText` permission prompts.
- **Hijacking normal copy:** a listener that prevents the default in the wrong place would break
  text copy. The target list and the text-selection check guard this, and the by-hand checks cover
  fields, the Assistant and dialogs.
- **References not rewritten:** `source == 'trigger-id'`, ids inside prompts or inputs, and
  `visits()` built from anything but a quoted literal are not rewritten. A copy inside the same
  pipeline can then still point at the original. The guide says so, matching what it already says
  for renaming.
- **Pasted triggers start real intake on Save:** if the target is running, a pasted connector or
  schedule trigger begins checking after Save. That is the same as adding a trigger by hand, but
  easier to do by accident. The guide warns about it.
- **Content from outside:** pasted text can come from anyone. It is only parsed as JSON, checked
  for shape, and put in the draft. It runs nothing, and the engine's own validation on Save
  (`pipeline.put`) is the real gate. Scripts named in `code.script` are files on the user's disk,
  as with an imported pipeline.
- **Big pastes far down the canvas:** placing below everything can put a paste out of view. Scrolling
  the first pasted box into view handles this.
