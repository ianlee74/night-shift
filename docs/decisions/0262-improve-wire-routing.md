# 0262: Improve the wire routing (#262)

**What was built.** `routeEdges` in `src/renderer/pages/pipeline/geometry.ts` now scores every line, curves included, instead of accepting any curve that misses the boxes. Each line's candidates are the default curve, an early-bend and a late-bend curve (only when `x2 - x1 > 2 × TURN`, and only if they miss every box), plus up to three free lane heights on each side of the midpoint, nearest first. A candidate scores 400 per other line it crosses plus a shape cost: default 0, bent curve 40, lane `dist + 80`; lower wins, ties go to the one listed first. Lines are routed in a fixed geometric order (source x, port y, target x, entry y, then `from`/`output`/`to`), then one refining pass lets each line free its lane and re-pick against all others, switching only on a strictly lower score. Routes are still returned in edge order with the same `Route` fields. A bounding-box check skips most pairs before the segment crossing test. Five tests in a new `describe("line routing")` in `test/auto-arrange.test.ts`; "The canvas" in USER-GUIDE and the canvas paragraph in PIPELINE-GRAPHS were reworded.

**Decisions taken** (the intent's open questions are unanswered; these are the spec's assumptions):
- Lines still enter a box level with its first output, keeping the "chain in one straight row" rule.
- Only routing changes; Auto-arrange (`layout.ts`) and box placement are untouched.
- A clean curve always beats a clean lane, and a lane is taken only when the crossing it saves (400) outweighs its extra rise and fall; this keeps lines curvy, as the owner asked.
- Bent curves are tried before lanes so a curve that clips a box corner can stay a curve.
- A fixed geometric order plus a refining pass makes routes independent of edge order, so lines don't flicker while dragging.
- Two lines from one box to two boxes in the same column in swapped order keep their unavoidable crossing as two curves; the guide tells users to swap the boxes or use **Auto-arrange**.

**Alternatives turned down:**
- Spreading entry points over a box's header: would break the straight-row rule (possible follow-up).
- Having Auto-arrange reorder boxes further: it already orders columns to cut crossings.
- Detouring round boxes for unavoidable same-column crossings: adds lanes without removing the crossing.
- A full search or several refining passes: one pass with at most 9 candidates per line keeps routing within the drag frame budget.

**Notes:** the build couldn't run commands other than git, so `npm ci`, typecheck, tests, the plan's fail-first check and the manual drag check were not done. Test 4's coordinates were worked out by hand and may need tuning. The likeliest test to need router tuning is "crosses no more lines in the examples than their hand-placed layouts do".
