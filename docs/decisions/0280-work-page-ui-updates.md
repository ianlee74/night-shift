# 0280: Work page UI updates (#280)

**What was built.** Three Work page changes, renderer only; no engine, CLI or schema change. *Group by ref:* the `min-width: 160px` rule in `work/work.css` now targets only `.wk-tools input[type="search"]`, so the checkbox keeps its natural size and sits next to its label; the choice stays in localStorage (`work.groupByRef`), unchanged. *All chip:* shows no number, its hint is "Every work item, newest first; more load as you scroll", and the count beside the search reads "N shown" instead of "N of M". *Scroll loading:* the **More** button, "Showing the newest N" and their focus code are gone. `PAGE` drops from 100 to 25. A sentinel (`.wk-end`, `data-testid="work-end"`) after the table is watched by an `IntersectionObserver` rooted at the shell's `.main` (viewport fallback) with a 300px bottom margin; it shows "Loading…" (`role="status"`) while a further page loads. Pure helpers `wantMore` and `nextShown` in `work/paging.ts` decide when to grow `shown`. Docs: USER-GUIDE (Work › Finding work), SPEC paging paragraph. Tests: `test/work-paging.test.ts` (PAGE, wantMore, nextShown); e2e asserts All text, no `work-more`, the count format and the checkbox gap.

**Decisions taken** (the intent's open questions went unanswered, so these are the assumed defaults):
- Keep Group by ref in localStorage, like theme and project; a packaged app's origin is stable. Moving it to a main-process setting was held back unless a restart check showed it lost.
- "N of M" becomes "N shown", because M was also only the loaded items.
- Keep fetching with a growing `limit: shown + 1`; `useCall` keeps old data while loading and rows are keyed by id, so scroll position and focus hold.
- `wantMore` loads only when near the end, idle, and the last answer (for the current `shown`) held more than `shown` rows, so the same page is never requested twice, even on live reloads or errors.
- A short page that doesn't fill the screen, or a sparse filter, keeps loading 25 at a time until the list overflows or the history ends.
- End/Down on the last row needs no extra code: scrolling it into view brings the sentinel near and loads the next page.
- Active and waiting items are still merged in regardless of age and don't affect `wantMore`. Other chips still count loaded rows.

**Alternatives turned down:**
- An offset or cursor API in `work.list`/`work.ledger`: not needed now; the follow-up if the near-quadratic refetch on sparse filters is slow.
- A virtualised table, or real totals on the chips: out of scope.
- Changing `ns work list` paging: only the app page changes.

**Notes:** `npm run typecheck` and `npm test` passed (1561 passed, 6 skipped). Not run: `npm run e2e`, the packaged-app restart check for Group by ref persistence, manual scroll checks, and the optional e2e scroll check, so persistence after restart and scroll loading are unverified by hand.
