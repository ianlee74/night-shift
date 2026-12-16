# Plan for #290: Make pipeline counts more visible

1. **Add the `Count` component.** Create `src/renderer/pages/home/Count.tsx`:
   ```tsx
   /** A count cell's number: a dim gray 0 when nothing happened, the number in normal text otherwise. */
   export function Count({ n }: { n: number }) {
     return n === 0 ? <span className="dim">0</span> : <>{n}</>;
   }
   ```
   Do not import anything from `../../lib` (it keeps the component testable without mocks).
   Check: `npm run typecheck`.

2. **Use it in the table.** In `src/renderer/pages/home/PipelineRows.tsx`, import `Count` from
   `./Count` (written the same way as the file's other local imports, e.g. `./ProjectNote`), then:
   - In flight: `<td className="num mono" data-testid={`ov-inflight-${r.id}`}><Count n={r.inFlight} /></td>`
   - Today: `<td className="num mono" data-testid={`ov-today-${r.id}`}><Count n={r.today} /></td>`
   Leave the Needs you cell, the averages and `drainLabel(r.inFlight, r.needsYou)` as they are.
   Update the file's header comment to say zero counts show dimmed.
   Check: `npm run typecheck`; run the app (`npm run dev`) and check that Home and Pipelines show
   gray 0s and white non-zero counts, with Needs you still amber.

3. **Add the test.** Create `test/pipeline-row-counts.test.ts`:
   - `renderToStaticMarkup(createElement(Count, { n: 0 }))` is `<span class="dim">0</span>`;
   - `n: 1` gives `1` and `n: 42` gives `42`, with no `dim`;
   - read `src/renderer/pages/home/PipelineRows.tsx` with `fs` and check it contains
     `<Count n={r.inFlight} />` and `<Count n={r.today} />` and not `{r.inFlight}</td>` or
     `{r.today}</td>`.
   Import `Count` from `../src/renderer/pages/home/Count.js` (with the `.js` extension, like the
   other tests).
   Check: `npx vitest run test/pipeline-row-counts.test.ts`.

4. **Update the user guide.** In `docs/USER-GUIDE.md`, in the Home **Pipelines** bullet (around
   line 262), after "**In flight**, **Needs you**, **Today** (today's runs)", add that a count of 0
   shows grayed out, so pipelines with activity stand out (see `design.md` for the wording).
   Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

5. **Full check and commit.** Run `npm run typecheck` and `npm test`; fix anything that fails. Commit
   with a message like "Gray out zero In flight and Today counts on the pipelines list (#290)".
