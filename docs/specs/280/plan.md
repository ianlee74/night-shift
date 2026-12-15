# Plan for #280: Work page UI updates

1. **Paging helpers.** `src/renderer/pages/work/paging.ts`: set `PAGE = 25`. Add
   `wantMore({ nearEnd, loading, loaded, shown }): boolean` and `nextShown(shown): number`, both
   as described in `spec.md` › Loading as you scroll. Update the doc comment on `pageOf` so it no
   longer mentions More.
   *Check:* add the `PAGE`, `wantMore` and `nextShown` cases to `test/work-paging.test.ts`, then
   run `npx vitest run test/work-paging.test.ts`.

2. **Checkbox CSS.** `src/renderer/pages/work/work.css`: change `.wk-tools input` to
   `.wk-tools input[type="search"]`. Delete the `.wk-more` rule. Add `.wk-end` (centred, small
   padding, about 1px tall when empty so the observer has a target).
   *Check:* `npm run dev`, open Work, and see the checkbox right beside "Group by ref" while the
   search box keeps its width.

3. **All chip and count.** `src/renderer/pages/Work.tsx`: render the count `<span>` only when
   `c.id !== "all"`. Change `work-count` to `{rows.length} shown`. In
   `src/renderer/pages/work/chips.ts`, set the All hint to "Every work item, newest first; more load
   as you scroll".
   *Check:* `test/work-chips.test.ts` still passes (update it if it asserts the hint). In the app,
   All has no number and the other chips do.

4. **Infinite scroll.** `src/renderer/pages/Work.tsx`:
   - Remove the More block, `moreBtn`, `firstNew`, `loadMore` and the focus effect that ran after
     More. Update the comments that mention More (lines near `shown`, `mergeRows`).
   - Add a `useRef` sentinel `<div className="wk-end" data-testid="work-end">` right after
     `.wk-scroll`'s contents, outside the Loading/Empty/table conditional. Show "Loading…" with
     `role="status"` when `list.loading && shown > PAGE`.
   - Add `nearEnd` state, set by an `IntersectionObserver` created in an effect. Its root is
     `box.current?.closest(".main") ?? null` and its `rootMargin` is `"0px 0px 300px 0px"`.
     Disconnect it on cleanup.
   - Add the effect on `[nearEnd, list.data, list.loading, shown]` that calls
     `setShown(nextShown(shown))` when `wantMore(...)` is true.
   *Check:* `npm run dev` with more than 50 items: scroll down, 25 more load each time, the
   position holds, and no duplicate `work.list` calls show in the devtools IPC log or console. Set
   the window very tall so that 25 rows don't fill it: pages keep loading until it overflows. Press
   End and then Down on the last row: the next page loads and focus stays put.

5. **Restart check for Group by ref.** No code change expected. Build with `npx electron-vite
   build`, run the built app with a fixed `NIGHT_SHIFT_HOME`, turn Group by ref on, quit, and
   start it again. It should still be on. If it isn't, stop and raise it on the PR. The fallback in
   `spec.md` › Risks is a scope change.

6. **E2E.** `e2e/graph-smoke.mjs`, in the Work section after `work-filter-all` is clicked:
   - assert the All chip's text is `All`;
   - assert `work-more` has count 0;
   - assert `work-count` matches `/^\d+ shown$/`;
   - check the checkbox-to-label gap is under 16px.
   Add the scroll check only if the fixture has more than 25 items.
   `scripts/site/record-demo.mjs` uses only `work-filter-all`, so it needs no change. Confirm with a
   grep for `work-more` and `work-count`.
   *Check:* `npm run e2e`.

7. **Docs.**
   - `docs/USER-GUIDE.md` › Work › Finding work: replace the "newest 100 … More" bullet and the
     Group by ref sentence with the text in `design.md`.
   - `docs/SPEC.md` (the Work paging paragraph, around line 1150): `PAGE` = 25. The extra row says
     whether there is more. A sentinel's `IntersectionObserver` (root `.main`) grows `shown` by
     `PAGE` through `wantMore`/`nextShown`, re-checked after every load. The All chip has no count.
     The count reads "N shown".
   *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

8. **Finish.** Run `npm run typecheck` and `npm test`, fix anything they report, then commit.
