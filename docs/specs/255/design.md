# Design for #255

These are the screens and states of the pipeline canvas in **Edit**, with labels exactly as the UI
will show them. Nothing changes in **Live**, except that Shift-click there acts as a plain click.

## Canvas states

1. **One box selected.** This is today's state: the box has an accent border and its inspector
   shows on the right.

2. **Several boxes selected.** Every selected box has the accent border (`gc-box sel`).

   ```
   ┌───────────┐      ┌───────────┐
   │ Triage  ▣ │      │ Reply   ▣ │     ▣ = accent border (selected)
   └───────────┘      └───────────┘
            ┌───────────┐
            │ Label   ▣ │
            └───────────┘
   ```

3. **Dragging a group.** Every moving box shows the grabbing cursor and is drawn at its new place.
   Lines, tags and frames follow the boxes as they move.

4. **Selection rectangle.** Shift-drag on empty canvas draws a rectangle (`gc-band`) with a 1px
   accent border and a faint accent fill. Boxes it touches join the selection when you let go.

5. **Frame border hover.** The dashed frame round a sub-pipeline keeps its look. Its border, a band
   10px wide, shows the `move` cursor and the tooltip "Drag to move this sub-pipeline and its
   steps". Pressing it selects the sub-pipeline, so the frame turns accent, its hidden lines show
   dashed and its inspector opens. Dragging moves the frame and everything in it.

6. **After Auto-arrange.**
   - The main flow is at the top.
   - Each sub-pipeline sits in a band of its own below it. The marker is at the left edge and its
     steps run to the right.
   - There are at least 48px between a frame and anything else.
   - A column with output tags is pushed far enough right that no tag reaches the next column.

## Inspector with several boxes selected

```
3 boxes selected

Triage
Label
Reply

Drag any of them to move them all. Shift-click a box to add or take it out.

[ Delete 3 boxes ]
```

- **Heading:** "N boxes selected". N is the count, always 2 or more.
- **Names:** one per line, in canvas order. A marker shows its sub-pipeline's name, a trigger its
  name.
- **Button:** **Delete N boxes**, styled like the other delete buttons in the inspector. It is only
  shown in Edit.

## Auto-arrange tooltip

"Lay every box out in columns, the way its lines run, with branches spread evenly, lines kept clear
of the boxes and each sub-pipeline in a band of its own below. Discard undoes it."

## Changes to docs/USER-GUIDE.md

### "Edit" section, under "### The canvas"

- **Move**, line 615. Replace it with:
  > **Move** a box by dragging it from anywhere on it except its output dots (dragging a dot draws
  > a line). A click without dragging only selects it.
  >
  > **Select several** with **Shift-click** or **Ctrl-click** (**⌘-click** on a Mac), which adds a
  > box or takes it out, or by **Shift-dragging** a rectangle on an empty part of the canvas: every
  > box it touches is added. Drag any selected box to move them all; they keep their places
  > relative to each other, and the move is one change to the draft. The inspector shows
  > **N boxes selected**, their names and **Delete N boxes**. A plain drag on empty canvas still
  > scrolls it.

- **Auto-arrange**, lines 616-621. Add at the end:
  > Each sub-pipeline gets a band of its own below the main flow, with space round its frame, and
  > columns are spaced so the tags on outputs don't reach the next column.

### "Sub-pipelines" section

- **Add one**, line 664. After "A dashed frame goes round the marker and the steps it leads to
  (steps the main flow also reaches stay outside it).", add:
  > **Drag the frame's border** to move the marker and every step in the frame together. Pressing
  > the border also selects the sub-pipeline. Shift-click the border to add the whole sub-pipeline
  > to a selection of several boxes.

- **Auto-arrange**, lines 684-685. Replace it with:
  > **Auto-arrange** lays the main flow out first, then puts each sub-pipeline in a band of its own
  > below it: the marker at the left edge, its steps to the right, and space round its frame. A
  > step in two sub-pipelines goes in the first one's band.

No other guide section changes. The Delete-key text at lines 625-626 still holds, because the key
deletes only a selected line.
