# Plan for #302

1. **Move the shared types and the helper.**
   - Move `LedgerExtra` from `src/renderer/pages/Work.tsx` to `src/renderer/pages/work/types.ts`
     and export it.
   - Move `ranFor` to `src/renderer/pages/work/totals.ts` and export it.
   - Update `Work.tsx` to import both, matching the existing import style in `Work.tsx`.
   - Check: `npm run typecheck`. The Work page renders as before.
2. **Add `refTotals` and `RefTotals`** to `src/renderer/pages/work/totals.ts`, as in spec.md
   (Scope 1). Keep it pure, importing types only.
   - Check: `npm run typecheck`.
3. **Write `test/work-ref-totals.test.ts`** with the cases in spec.md (Tests that prove it).
   - Check: `npx vitest run test/work-ref-totals.test.ts` passes, and the existing
     `test/work-totals.test.ts` still passes.
4. **Split the group heading** in `src/renderer/pages/Work.tsx`.
   - Compute `members` and `t = refTotals(...)` where `size` is computed today, and set
     `size = members.length`.
   - With `hasExtra`, render the label cell `colSpan={7}`, with a comment listing the columns it
     spans. Then render the Run time cell and the Cost cell with the texts, tooltips and test ids
     from spec.md and design.md.
   - Without `hasExtra`, keep the single `colSpan={6}` cell.
   - Check: run the app (`npm run dev`) and turn on Group by ref.
     - Totals match the sum of the rows below.
     - A running item's group total ticks.
     - Tooltips read as specified.
     - A group with no calls has an empty Cost cell.
5. **Styles** in `src/renderer/pages/work/work.css`: only if needed, so the total cells keep the
   heading's background and bold, and the label cell doesn't wrap differently than today.
   - Check by eye in light and dark themes.
6. **Update the guide** in `docs/USER-GUIDE.md`. Rewrite the Group by ref bullet (around line 298)
   as given in design.md, including that the CLI groups without totals.
   - Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.
7. **Final checks:** run `npm run typecheck` and `npm test`, then commit.
