# Design for #280: Work page UI updates

## Toolbar

```
[ Filter by title, id, ref, kind or step; ref:123 searches all work ]  Pipeline [All ▾]  Stage [Any ▾]  ☐ Group by ref   12 shown
```

- **Group by ref:** the checkbox comes first, then the label "Group by ref", 6px apart (the
  label's existing gap). The search box keeps its 160px minimum width. The tooltip is unchanged.
- **Count:** "N shown", where N is the number of rows in the list after the chip, Stage and text
  filters. It replaces "N of M" and keeps `data-testid="work-count"`.

## Chips

```
All   Active 3   Needs you 1   Running 1   Waiting 2   Failed 0   Done 18
```

- **All** has no number. Its tooltip is "Every work item, newest first; more load as you scroll".
- The other chips keep their counts and colours. Needs you is amber when above 0, and Failed is red
  when above 0.

## The list's end

| State | What shows under the table |
|---|---|
| First load | "Loading…" in place of the table (unchanged) |
| More items exist, not near the end | nothing visible (an empty sentinel) |
| Loading the next 25 | "Loading…", dim and small, centred, announced as a status |
| No older items | nothing |
| No rows match the filter | the Empty text, with the sentinel under it (loading continues while there is more) |

There is no **More** button and no "Showing the newest N" text.

## Keyboard

Up, Down, Home and End work as before. Moving to the last row scrolls it into view, which loads
the next 25. Focus stays on that row, and Down then moves into the new rows.

## docs/USER-GUIDE.md changes (Work › Finding work)

Replace the second bullet with:

> - The list loads the newest 25 items, and 25 more each time you scroll near its end, until
>   there are no older ones. Items still active or waiting on you are always listed, however old.
>   **All** has no count, because the list doesn't know how many items there are in total. The
>   other chips' counts, **Stage** and the count beside the search ("N shown") work on the items
>   loaded so far. With a project chosen, only its pipelines' items are loaded.

In the **Group by ref** bullet, keep "It's remembered on this PC." and the rest unchanged.

Check that nothing else in the guide mentions the Work page's **More** button or "newest 100". The
other "More" matches in the guide are unrelated (trigger search, GitHub options).
