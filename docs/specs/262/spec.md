---
issue: 262
type: Feature
risk: medium
files_touched:
  - src/renderer/pages/pipeline/geometry.ts
  - test/auto-arrange.test.ts
  - docs/USER-GUIDE.md
  - docs/PIPELINE-GRAPHS.md
---

# Spec for #262: Improve the wire routing

## Goal

Lines on the pipeline canvas (and on the Assistant and website diagrams, which share the router)
no longer cross where a nearby route wouldn't. Lines stay single smooth curves wherever a clean
curve exists.

## Scope

All changes are inside `routeEdges` in `src/renderer/pages/pipeline/geometry.ts`, plus its header
comment:

1. **Every line is scored, curves included.** A direct curve is no longer accepted just because it
   misses the boxes. Every line picks from a small fixed set of candidate shapes, scored by how many
   other lines each one crosses.
2. **More curve shapes before a lane.** Besides today's curve, a line may try a curve that bends
   early (near its port) or late (near its target). These bends can miss a box that today's curve
   clips, so the line stays a curve where it now becomes a lane.
3. **Better lane candidates.** Lanes also try the nearest free height just past each box or lane in
   the way, above and below. Today only the two nearest heights on each side are tried, so the gap
   below or above a box in the way is often missed.
4. **The order doesn't depend on edge order.** Lines are routed in a fixed geometric order. Then one
   refining pass lets each line re-pick its shape against all the others, including lines routed
   after it.

## Non-goals

- **Spread entry points.** Every line still comes in level with the box's first output
  (`entryY`). This is open question 2 in the intent, left unanswered; it would change the
  "straight row" rule.
- **Auto-arrange.** `layout.ts` is unchanged. It already orders columns to cut crossings, and box
  placement doesn't change.
- **Unavoidable crossings.** Two lines from one box to two boxes *in the same column*, in swapped
  vertical order, must cross with any left-to-right route. They stay two curves with one crossing;
  no detour round the boxes is made for them. Auto-arrange avoids this layout. With hand placement,
  the fix is to move a box.
- The dashed hidden lines to a sub-pipeline in `GraphCanvas.tsx`, which draw their own curve.
- The `Route` shape, the order of the result, and `entryY`/`portY`/box sizes.

## Behaviour

`routeEdges(boxes, edges)` still returns one `Route` per edge whose two boxes exist, **in edge
order**, with the same fields (`edge`, `curves`, `d`, `label`).

For each line, with port `(x1, y1)` and entry `(x2, y2)`:

**Candidates** (at most 3 curves and 6 lanes per line):

- *Curves*, only when `x2 >= x1 + TURN` (as today):
  - `default`: today's curve, `c = max(TURN, (x2 - x1) / 2)`, controls `(x1 + c, y1)`, `(x2 - c, y2)`.
  - `early`: controls `(x1 + TURN, y1)`, `(x1 + TURN, y2)`. Only when `x2 - x1 > 2 * TURN`.
  - `late`: controls `(x2 - TURN, y1)`, `(x2 - TURN, y2)`. Only when `x2 - x1 > 2 * TURN`.
  - A curve with a sample inside any box (`inside`, 32 samples, as today) isn't a candidate.
- *Lanes*: today's forward and loop shapes (`shape(ly)`), with the same `lo`/`hi` span, `blocked`
  intervals and `free` test. Lane heights come from today's candidate list (`y1`, `y2`, the
  midpoint, and every blocked edge), filtered to free heights. The new rule picks up to three below
  the midpoint and up to three at or above it, nearest first by `dist`. This lets the gap past a box
  in the way be tried. A lane may not use a stretch another lane already holds (as today); during
  the refining pass a line's own lane doesn't block it.
- Lanes are candidates for every line, not only when no curve fits. A forward line that skips
  columns past a box still has no curve candidate, so it takes a lane as today.

**Score** of a candidate, against the other lines already placed (excluding lines that meet it by
design: same target box, or same output, as `meets` does today):

- `400 ×` the number of lines it crosses, using `crosses` on 12-sample polylines as today, plus
- its shape cost: `default` 0, `early`/`late` 40, a lane `dist(ly) + 80`.

So a curve with no crossings always beats a lane with no crossings, and `default` beats a bent
curve when both are clean. A line takes a lane only when the lane crosses fewer lines and its extra
rise and fall costs less than the crossing it saves. Lower score wins. Ties go to the candidate
listed first, in the order default, early, late, then lanes nearest first, with the higher lane
first on equal distance (as today's `p - q`).

**Order.** Lines are routed in this order: by source box x, then source port y, then target box x,
then target entry y, then the strings `from`, `output ?? ""` and `to`. The input order never
matters: the same set of edges, listed in any order, gives identical routes.

**Passes.**

1. Each line in that order picks its best candidate against the lines placed before it. A lane's
   stretch is reserved as it is picked.
2. One refining pass in the same order. Each line frees its lane (if it has one) and is scored
   against **all** the other lines. It changes only when a candidate scores **strictly** lower than
   its current pick (re-scored now). It then reserves its new lane, if any.

**Unchanged results.** A line whose `default` curve misses every box and crosses nothing keeps
exactly today's curve and label. A plain chain is still a row of straight lines.

**Label.** The label for a curve is its midpoint (`pointAt(c, 0.5)`). For a lane it is
`[(x1 + x2) / 2, ly]`, as today.

**Cost.** At most 9 candidates per line, each tested against every other line in two passes.
Before the segment test, a quick check of the two polylines' bounding boxes skips most pairs
(`crosses` today only checks x per segment). This keeps routing inside the drag frame budget for
pipelines of the size the examples have (tens of lines).

## Edge cases

- An edge whose source or target box is missing: no route (as today).
- A line from a box to itself, or to a box left of or level with it (`x2 < x1 + TURN`): no curve
  candidates, only loop lanes (as today, but now scored against all lines).
- Several lines from one output, or into one box: they meet by design and never count as crossing
  each other.
- No free lane height and no clean curve: the line takes the nearest height in `ys` (today's
  fallback `ys[0]`). Never leave a line without a route.
- `x2 - x1` between `TURN` and `2 × TURN`: only the `default` curve; the bent curves would
  overshoot.
- Live dragging: the same boxes always give the same routes (no randomness, no dependence on edge
  order), so lines don't flicker while the pointer is still.

## Tests that prove it

In `test/auto-arrange.test.ts`, in a new `describe("line routing", ...)` that reuses its exported
`crossings` helper and builds `Placed` boxes by hand. Each new crossing test must fail on today's
router: check it before changing `geometry.ts`.

1. **A clean curve is unchanged.** One box at `(0, 0)` and one at `(400, 0)` with one line: the
   route is one curve equal to `[[200,40],[300,40],[300,40],[400,40]]`.
2. **A line goes under a box rather than cross the line into it** (the swapped fan-out with
   targets in different columns, the likely shape of the screenshot). `P` at `(0, 0)` with outs
   `["a", "b"]` (ports y 40 and 60). `T1` at `(300, 90)`, one out (entry y 130, box y 90 to 146).
   `T2` at `(900, 50)`, one out (entry y 90). Edges `P.a → T1` and `P.b → T2`. Today `P.b → T2` is
   a direct curve above `T1` and crosses `P.a → T1`: `crossings` is 1. After the change it is 0,
   and no route sample is inside a box.
3. **Order doesn't matter.** For test 2's boxes and for each example pipeline in
   `filledSamples()` (hand-placed positions), routing the edges reversed gives the same `d` for
   every edge as routing them in order.
4. **A bent curve stays a curve where today's curve clips a box.** Build a line whose `default`
   curve has a sample inside a third box's corner while its `late` (or `early`) curve misses it.
   Today the line is a lane (`curves.length === 3`). After the change, `curves.length === 1` and no
   sample is inside a box.
5. **An unavoidable crossing stays a curve.** `P` at `(0, 0)` with outs `["a", "b"]`; `T1` at
   `(400, 100)` and `T2` at `(400, 0)`, each with one out; edges `P.a → T1`, `P.b → T2`.
   `crossings` is 1 and both routes are one curve each.
6. **Existing tests keep passing unchanged**: the branch test (`crossings` 0), the loop and skip
   test (`<= 1`), "sets a plain chain in one level row with straight lines", "crosses no more lines
   in the examples than their hand-placed layouts do", and `test/site.test.ts` "draws every sample
   exactly as before…" (its fixture calls the same `routeEdges`, so both sides move together; the
   fixture is not edited).

`npm run typecheck` and `npm test` pass.

## Risks

- **"Crosses no more … than their hand-placed layouts do" (`after <= before`).** A better router
  also lowers `before`, so an example could start failing. If it does, fix the router (scores,
  candidates), never the test or its limit.
- **Lines may look different on existing pipelines.** Some lines that were curves become lanes
  (when that removes a crossing), and the website's sample diagrams can change. Scores are set so
  this only happens to remove a crossing. Check the example pipelines on the canvas by eye.
- **Drag speed.** Routing runs on every pointer move. Two passes with up to 9 candidates each cost
  more than today. The bounding-box check and the fixed candidate cap bound it. Check by hand by
  dragging in the largest example; there is no timing test (it would be flaky).
- **Lane reservation in the refining pass.** Freeing and re-reserving a line's lane must not let
  two lanes share a stretch. The existing "no two lines on one lane" checks in `checkClean` cover
  this.
- The screenshot couldn't be viewed. If the owner's case is a same-column swap (non-goal), it
  stays at one crossing.
