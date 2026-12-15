# Intent for #280: Work page UI updates

This is the intent comment on the issue (`<!-- sdlc:intent -->`). Nobody answered its open
questions, so each one below shows the default this spec takes. A reviewer can overrule any of
them on the pull request.

## Summary

Three changes to the Work page list (`src/renderer/pages/Work.tsx`):

1. Put the **Group by ref** checkbox right next to its label, and keep the choice between sessions.
2. Show no count on the **All** filter chip.
3. Remove the **More** button. Load 25 more items each time the user scrolls near the bottom of
   the list.

## Type and rationale

Feature. Item 1 is a small layout bug, but the issue as a whole changes how the page works: More
is replaced by loading as you scroll, and the page size drops from 100 to 25.

## Problem or goal

- **Checkbox misalignment:** in the Work toolbar the checkbox sits well to the left of "Group by
  ref". The cause is `.wk-tools input { min-width: 160px; }` in
  `src/renderer/pages/work/work.css`. It was meant for the search box but also applies to the
  checkbox, so the checkbox takes up 160px and its box is drawn away from the label.
- **Persistence:** the code already saves the choice in localStorage (`work.groupByRef`). Either
  it doesn't survive restarts (for example because the dev server's origin or port changes), or the
  report is based on how the checkbox looks. This needs checking.
- **All count:** the chip shows `counts.all = items.length`. That counts only the loaded rows, not
  every item there is, so the number is misleading.
- **More:** the list loads `PAGE` (100) items at a time and has a More button with "Showing the
  newest N".

## Acceptance hints

- The checkbox sits right next to "Group by ref", and the search box keeps its minimum width.
- Group by ref stays on or off after the app restarts.
- The All chip shows no number. The other chips keep theirs.
- There is no More button. Scrolling near the end of the list loads the next 25 items until there
  are none left, and the same page is never loaded twice. Items that are active or waiting on you
  are always listed.
- The guide and spec describe the new behaviour. Typecheck and tests pass.

## Open questions (unanswered, default taken)

1. *Is the "not persisted" report real, and should the choice move to app settings?*
   **Default:** keep localStorage, which is what the theme, the chosen project and the Assistant
   width already use. In a packaged app the renderer loads from a file, so its origin is stable and
   localStorage survives a restart. In dev, a changed renderer URL or port loses it. The build step
   checks a relaunch with the same `NIGHT_SHIFT_HOME`. Only if the value is lost there does it move
   to a main-process setting (see `spec.md`, Risks).
2. *Should the count beside the search box ("N of M") change too?*
   **Default:** yes. M is also only the loaded items, so it becomes just the number of rows the
   list shows, as "N shown".
3. *Should End or ArrowDown on the last row load more?*
   **Default:** yes, with no extra code. Focusing the last row scrolls it into view. That brings
   the end-of-list marker into view, which loads the next page the same way scrolling does.
4. *Does `ns work list` paging stay the same?*
   **Default:** yes. Only the app's Work page changes.
