# Design for #329: copy and paste on the pipeline canvas

The change is small: two buttons, one hint line, short notes, and three keyboard shortcuts. There
are no new screens.

## Where it shows

The pipeline canvas, in **Edit** mode only. **Live** mode is unchanged and ignores the shortcuts.

## Shortcuts

| Keys | Mac | What it does | When |
| --- | --- | --- | --- |
| Ctrl+C | ⌘C | Copies the selected boxes and the lines between them | One or more boxes selected, focus not in a text field or dialog, and no page text selected |
| Ctrl+X | ⌘X | Copies them, then takes them out of the draft | Same as Ctrl+C |
| Ctrl+V | ⌘V | Pastes copied boxes into this draft | The clipboard holds boxes copied from Night Shift, and focus is not in a text field or dialog |

In a text field, the Assistant or a dialog, the keys copy and paste text as they always have.

## Multi-box inspector (several boxes selected, Edit mode)

```
3 boxes selected
 • Triage
 • Draft reply
 • Ask me
Drag any of them to move them all. Shift-click a box to add or take it out.
Ctrl+C copies them and Ctrl+V pastes, here or in another pipeline.
[ Copy 3 boxes ]  [ Cut 3 boxes ]  [ Delete 3 boxes ]
```

- The hint line is one paragraph. On a Mac it reads "⌘C copies them and ⌘V pastes, here or in
  another pipeline."
- **Copy N boxes**: an ordinary button, `data-testid="copy-boxes"`. Tooltip: "Copy them, with the
  lines between them, to paste here or in another pipeline (Ctrl+V)".
- **Cut N boxes**: an ordinary button, `data-testid="cut-boxes"`. Tooltip: "Copy them, then take
  them out of the draft".
- **Delete N boxes**: unchanged (danger style).
- In Live mode, the inspector shows no buttons, as now.

## Notes after an action

These show in the usual place under the toolbar, where "Saved." shows:

- After Copy: **Copied 1 box.** / **Copied N boxes.** N counts a sub-pipeline's frame steps too.
- After Cut: **Cut N boxes. Paste puts them back; Discard undoes it.**
- After Paste: **Pasted N boxes.**
- Error, bad clipboard content: **That isn't a pipeline piece Night Shift can paste.**
- Error, clipboard blocked (buttons only): **Couldn't reach the clipboard.**

## States after a paste

- The pasted boxes are selected:
  - one box opens its own inspector;
  - several show the multi-box inspector above.
- The first pasted box is scrolled into view.
- **Save** and **Discard** become enabled, because the draft is now dirty.
- Problems the paste causes (a connection this project doesn't have, a line to a missing step)
  show in the canvas's problems list within a moment, and the boxes are flagged, as for any edit.

## Changes to docs/USER-GUIDE.md

In **Edit** (the bulleted list), replace the end of the **Select several** bullet:

> The inspector shows **N boxes selected**, their names, **Copy N boxes**, **Cut N boxes** and
> **Delete N boxes**.

Add this bullet straight after it:

> - **Copy and paste** boxes with **Ctrl+C** and **Ctrl+V** (**⌘C** and **⌘V** on a Mac), or
>   **Ctrl+X** (**⌘X**) to cut. This works for one box or a selection, in Edit. Lines between the
>   copied boxes come too; lines to boxes you didn't copy don't. Copying a sub-pipeline's marker
>   brings the steps in its frame. Paste into the same pipeline or open another one, switch to
>   Edit and paste there.
>
>   Pasted boxes keep their ids where they are free and get numbered ones (`implement-2`) where
>   they aren't. They keep their places if nothing is there, or else go below everything, and they
>   are selected, so you can drag them together. An Ask me step's chat step and `visits('id')` in
>   rules follow the new ids when that step was copied too. `source == 'trigger-id'` doesn't, so
>   check it. A pasted trigger watches the same thing as the original, so change it, or both take
>   in the same items once saved. Connections, tools and functions are pasted as written: if the
>   pipeline's project doesn't have them, the problems list says so.
>
>   It all goes into the draft: **Discard** undoes it. In a text field, the keys copy and paste
>   text as usual. What's copied is plain text (JSON) on the clipboard, so it can be shared and
>   pasted on another computer.

In **Sub-pipelines**, add this sentence to the **Add one** bullet, after the one about
Shift-clicking the border:

> Copying the sub-pipeline (Ctrl+C with its marker selected) copies the steps in its frame with it.
