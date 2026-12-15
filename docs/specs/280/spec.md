---
issue: 280
type: Feature
risk: medium
files_touched:
  - src/renderer/pages/Work.tsx
  - src/renderer/pages/work/paging.ts
  - src/renderer/pages/work/chips.ts
  - src/renderer/pages/work/work.css
  - test/work-paging.test.ts
  - e2e/graph-smoke.mjs
  - docs/USER-GUIDE.md
  - docs/SPEC.md
---

# Spec for #280: Work page UI updates

## Goal

The Work page's list should feel continuous and its numbers should be honest:

- The **Group by ref** checkbox sits right next to its label, and the choice survives an app
  restart.
- The **All** chip shows no count, because the page never knows the total.
- The **More** button is gone. Scrolling near the end of the list loads the next 25 items.

## Scope

- The Work page toolbar, chips, count and list paging (`src/renderer/pages/Work.tsx`).
- The paging helpers and the page size (`src/renderer/pages/work/paging.ts`, `PAGE` 100 → 25).
- The CSS that misplaces the checkbox, and the CSS for the More block, which is removed
  (`src/renderer/pages/work/work.css`).
- The All chip's hint (`src/renderer/pages/work/chips.ts`).
- The guide (Work › Finding work) and `docs/SPEC.md` (the Work paging paragraph).

## Non-goals

- `ns work list` paging and flags. They stay exactly as they are.
- Engine commands. `work.list`, `work.ledger` and `needs.list` are unchanged. The page keeps
  fetching with a growing `limit: shown + 1`. No cursor or offset API is added, because it isn't
  needed: `useCall` (`src/renderer/lib.ts`) keeps its previous `data` while new arguments load and
  rows are keyed by id, so a bigger page replaces the rows in place, and the scroll position and
  focus survive.
- Real totals on the chips. Every chip except All still counts the loaded rows, as today.
- Moving Group by ref into app settings, unless the restart check in the plan fails (see Risks).
- A virtualised table.

## Behaviour

### 1. Group by ref checkbox

- The `min-width: 160px` rule applies only to the search box (`.wk-tools input[type="search"]`).
  The checkbox goes back to its natural size, and the label's existing `display: flex; gap: 6px`
  puts it right next to "Group by ref".
- The choice is still stored in localStorage under `work.groupByRef` (`"1"` or `"0"`) and read
  when the page mounts. That is unchanged.

### 2. All chip

- The **All** chip shows just "All", with no number. The `<span>` with the count is not rendered
  for `all`. **Active**, **Needs you**, **Running**, **Waiting**, **Failed** and **Done** keep
  their counts and colours.
- The All hint becomes "Every work item, newest first; more load as you scroll".
- The count beside the search box (`data-testid="work-count"`) shows `{rows.length} shown`
  instead of `{rows.length} of {items.length}`. It still counts the rows on screen after the chip,
  Stage and text filters.

### 3. Loading as you scroll

- `PAGE` is 25. The page starts at `shown = PAGE` and resets to `PAGE` when the pipeline or
  project changes, or when the screen is reused for another link, as it does today.
- The More block (`.wk-more`, `data-testid="work-more"`, "Showing the newest N") is removed, along
  with `moreBtn`, `firstNew`, `loadMore` and the effect that moved focus after More.
- A sentinel element (`<div className="wk-end" data-testid="work-end">`) sits right after the
  table, **outside** the Loading/Empty/table branch, so it exists even when a filter leaves no
  rows. It also shows the status:
  - while a further page loads: "Loading…" (dim, small, `role="status"`);
  - when there are no older items (`list.data` has loaded and holds fewer than `shown + 1` rows):
    nothing.
- An `IntersectionObserver` watches the sentinel. Its root is the shell's vertical scroller
  (`box.current.closest(".main")`, or `null` for the viewport when there is no match) and its
  `rootMargin` is `"0px 0px 300px 0px"`, so loading starts a little before the end shows. The
  callback stores `nearEnd: boolean` in state.
- One effect decides when to load. It depends on `nearEnd`, `list.data`, `list.loading` and
  `shown`. When `wantMore({ nearEnd, loading: list.loading, loaded: list.data?.length ?? null,
  shown })` is true, it calls `setShown(nextShown(shown))`.
  - `wantMore` is a pure helper in `paging.ts`. It returns true only when `nearEnd` is true,
    `loading` is false, `loaded` is not null, and `loaded > shown`, which means the last answer was
    for the current `shown` and it says there is more.
  - `nextShown(shown)` returns `shown + PAGE`. It is called with the current `shown`, never a
    stale closure. Between `setShown` and the next answer, `loaded` is the old `shown + 1`, which
    is ≤ the new `shown`, so `wantMore` stays false. The same page can't be requested twice, even
    when a live-topic reload flips `loading`.
- Because the effect runs again whenever a load finishes, a short first page that doesn't fill the
  screen keeps loading 25 more until the list overflows (the sentinel leaves the margin) or no
  older items are left. A user parked at the bottom gets the next page as soon as the current one
  arrives.
- Active items and items waiting on you are still merged in by `mergeRows` (the `active: true,
  limit: 500` calls are unchanged), so they are listed however old they are. They don't change
  `wantMore`, which looks only at `list.data`.
- Keyboard: Up, Down, Home and End are unchanged. End or Down on the last row focuses that row,
  and the browser scrolls it into view. That brings the sentinel into the margin and loads the
  next page. Focus stays on the row it was on. New rows appear below it, and the next Down moves
  into them.

## Edge cases

- **Filtered chip, Stage or text filter with few matches:** the sentinel stays in view, so pages
  keep loading until the list overflows or the history ends. That is what "load as you scroll"
  means when the filters work on loaded rows. The sentinel's "Loading…" shows progress. See Risks
  for the cost.
- **No rows match (Empty shown):** the sentinel is still rendered below the Empty text, so loading
  continues as above. The Empty text stays until something matches or the history ends.
- **`ref:` search:** the engine filters by `ref`, so paging works on the matching items only, and
  it usually ends after one page.
- **Group by ref:** a newly loaded older item can join a group whose heading is above the
  viewport. That group's item count grows and the item is inserted in the group, not at the bottom.
  This is accepted. Groups stay ordered by their newest item, so the groups already on screen keep
  their order.
- **Live updates:** a `work.*` topic reloads with the current `shown + 1`. New items push the
  oldest loaded row past `shown`, and `loaded > shown` stays true, so nothing extra loads unless
  the sentinel is near.
- **Error loading a page:** `list.error` shows in the existing `Err` banner. `loading` goes false
  and `loaded` is still the old length (≤ `shown`), so loading doesn't retry in a loop. The next
  live reload or a scroll retries it.
- **Pipeline or project change:** `shown` resets to 25. The rows from the old scope stay until the
  new answer arrives, as today.
- **Inspector open:** the ledger is narrower but scrolls in the same `.main` scroller, so nothing
  changes.

## Tests that prove it

Unit tests (vitest, `test/work-paging.test.ts`; there is no DOM test setup, so the logic lives in
pure helpers):

- `PAGE` is 25.
- `wantMore`: true only for `{ nearEnd: true, loading: false, loaded: shown + 1, shown }`. False
  when not near the end, while loading, when `loaded` is null, when `loaded === shown` (no more),
  and when `loaded` is the old `shown + 1` after `shown` grew (the in-flight case).
- `nextShown(25) === 50`.
- The existing `pageOf` and `mergeRows` tests still pass.

End-to-end (`e2e/graph-smoke.mjs`, in the Work section that already opens `work-filter-all`):

- The All chip has no number: its text is `All`.
- `work-more` doesn't exist.
- `work-count` matches `/^\d+ shown$/`.
- The Group by ref checkbox is next to its label: the gap between the checkbox's right edge and
  the label text's left edge is under 16px (measured with `boundingBox`).
- If the fixture has more than 25 items, scrolling `work-end` into view raises the row count
  above 25. Skip this check when the fixture is smaller.

Manual checks (in the pull request):

- In a packaged build (or the built app, as `npm run e2e` launches it, not `npm run dev`), turn on Group by ref, quit, start again with the same
  `NIGHT_SHIFT_HOME`, and see that it's still on.
- With more than 50 items, scroll to the end: 25 more load each time, the scroll position holds,
  and the "Loading…" status shows while they load.

Then run `npm run typecheck` and `npm test`, including `test/user-guide.test.ts` and
`test/doc-links.test.ts`.

## Risks

- **Cost on sparse filters (main risk).** Chips, Stage and the text filter work on loaded rows, so
  a chip with few matches (for example Failed) or a text search with no match walks the history 25
  at a time. Each step refetches the whole growing list twice (`work.list` and `work.ledger` with
  `limit: shown + 1`), which is roughly quadratic in the history length. More had the same cost,
  but only one click at a time. Accepted for now: the user can see it working, and it stops when
  the history ends. If it is slow on large data, the follow-up is an offset or cursor in
  `work.list`/`work.ledger`, outside this change.
- **Scroll root.** The ledger scrolls inside the shell's `.main`, not `.wk-scroll` (which only
  scrolls sideways). If the observer's root is wrong, the sentinel never fires inside the margin.
  The `closest(".main")` root with a viewport fallback, plus the e2e scroll check, covers this.
- **Persistence.** If the restart check shows `work.groupByRef` lost in a packaged build, the
  fallback is to store it in the main process (a small `ui.prefs` get/set over the existing IPC
  `call`). That would add `src/main` files and a guide note. It is not planned.
- **Docs drift.** The guide's "newest 100 … More" and "loaded so far" text and the SPEC paging
  paragraph must change in the same commit, or Help and the Assistant describe a button that
  doesn't exist.
