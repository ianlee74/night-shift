# 0302: Ref level cost summary and runtime for work (#302)

**What was built.** With **Group by ref** on, the Work page's group heading rows now show the summed **Run time** and **Cost** of that ref's items, in the Run time and Cost columns. With the ledger (`hasExtra`), the heading is a label cell spanning 7 columns (#, Ref, Title, Pipeline, Stage, Step, Age; a comment names them), then two `num mono` cells, `work-group-runtime-<key>` and `work-group-cost-<key>`. Without the ledger it stays one 6-column cell, as before. `LedgerExtra` moved from `Work.tsx` to `work/types.ts`, and `ranFor` moved to `work/totals.ts`. A new pure `refTotals(extras, now)` there returns `{ms, timed, running, cost, calls, unknown}`. The run time ticks with `useNow` while any member runs. Cost is empty with no AI calls, and "—" when there are calls but no known cost. Tooltips give the item count ("· running now"), the AI call count and how many items have no known cost. "N items" now comes from the same member list as the totals. The Group by ref bullet in USER-GUIDE was rewritten. `test/work-ref-totals.test.ts` has six cases. No `work.css` change was needed.

**Decisions taken** (nobody answered the open questions, so the assessment's defaults apply):
- The totals cover only the rows shown, after filters and paging, which are the same rows "N items" counts. Tooltips say "items shown", and a `ref:` search loads an issue's whole history for a full total.
- The totals go in real cells under the matching columns, not as text in the heading label.
- The AI call count goes in the Cost tooltip only, as on per-item cells.
- Partly known costs are summed from the known ones, and items with no ledger entry add nothing but still count in "N items".
- The CLI (`ns work list --group-ref`) stays as it is. The guide says it groups without totals.

**Alternatives turned down:**
- Totals over all history. That needs a new host query or a `work.ledger` change.
- Totals as inline heading text.
- A visible AI-call count.
- Totals for items without a ref.
- Precomputing a per-key member map. Filtering `rows` per heading, as the count already did, is cheap enough.

**Notes:** the build had no shell, so `npm ci`, `npm run typecheck`, `npm test` and the app were not run. The heading cells and ticking weren't checked by eye in light or dark theme.
