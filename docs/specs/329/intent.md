# Intent for #329: Add copy and paste support

Taken from the intent comment on the issue. Its open questions had no answers when the spec was
written, so the spec picks defaults. They are listed at the end as **Decisions (defaults)**.

## Summary

Let users copy one box or a multi-box selection from a pipeline in the editor and paste it into the
same pipeline or a different one. Any lines between the copied boxes come along too.

## Type and rationale

Feature. The pipeline editor can select several boxes (#255), move them and delete them
(`withoutBoxes`), but it has no copy, cut or paste. This adds new behaviour; nothing that exists
today is broken.

## Problem or goal

Today, reusing part of a pipeline means rebuilding each step by hand, or copying the whole pipeline
(#63). The goal:

- In Edit mode, copy the selection with Ctrl+C / ⌘C, or with a button in the multi-box inspector.
  The selection can be a step, a trigger, a sub-pipeline or several boxes.
- Paste with Ctrl+V / ⌘V into the current draft or into another pipeline's draft.
- Lines whose both ends are among the copied boxes go with them. Lines to boxes that weren't copied
  are dropped.
- Pasted boxes get ids that don't clash with the target. They are placed so they don't sit on top
  of the originals, snapped to the grid. After pasting they are selected, so they can be dragged as
  a group.
- Keyboard handling follows the existing Delete-key rules: Edit mode only, and not while typing in
  an input or while a dialog is open.

## Affected areas

- `src/renderer/pages/Pipelines.tsx`: the selection state, the keyboard handling, and the
  multi-box inspector with **Delete N boxes**.
- `src/renderer/pages/pipeline/selection.ts` and a new sibling with pure copy/paste helpers.
- `src/renderer/pages/pipeline/types.ts`: the shapes and `freshId`.
- `docs/USER-GUIDE.md`: the editing list near **Select several**.
- Tests for the helpers.

## Acceptance hints

- Copying 3 linked steps and pasting gives 3 new steps with new unique ids, their 2 internal lines,
  and no lines to outside boxes.
- Pasting into a different pipeline works. The result passes the graph check on Save, or the
  problems are shown.
- Paste changes only the draft, so **Discard** undoes it.
- Copy and paste inside text fields still work as normal text copy and paste.
- The user guide documents the shortcuts and buttons with their exact labels.

## Decisions (defaults; the open questions were not answered)

1. **Clipboard:** the system clipboard, holding plain text: a JSON fragment tagged with
   `"nightShift": "pipeline-fragment"`. It survives switching pipelines and can be shared as text.
   Paste only does something when the tag is there.
2. **Cut and Duplicate:** Cut (Ctrl+X / ⌘X, and a **Cut N boxes** button) is included. Duplicate
   is not: Copy then Paste does the same.
3. **References:** references between copied boxes are rewritten to the new ids. That covers lines,
   an Ask me step's `session`, and `visits('id')` in rules. References to boxes that weren't copied
   stay as they are, and the draft's graph check shows any that are now broken.
4. **Triggers and sub-pipelines:** both can be copied. Copying a sub-pipeline's marker brings the
   steps in its frame.
5. **Missing connections or tools:** they are pasted as they are. The existing draft check, and the
   check on Save, report them.
6. **Placement:** pasted boxes keep their own places when nothing in the target is there.
   Otherwise they go below everything in the target, keeping their spacing, snapped to the 10 px
   grid. They are selected and scrolled into view.
