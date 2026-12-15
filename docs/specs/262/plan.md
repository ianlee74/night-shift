# Plan for #262: Improve the wire routing

1. **Write the failing tests first.** Change `test/auto-arrange.test.ts`: add
   `describe("line routing", ...)` with tests 1 to 5 from spec.md, building `Placed` boxes by hand
   and using the file's `crossings` helper. For test 4, find coordinates where today's curve clips a
   box corner and a late or early bend misses it. Check them by running the test: it must show a lane
   (`curves.length === 3`) today.
   *Check:* `npx vitest run test/auto-arrange.test.ts`. Tests 1 and 5 pass. Tests 2 and 4 fail
   (test 2 with `crossings` 1). Test 3 may fail. If test 2 doesn't fail, the coordinates are
   wrong: fix them before going on.

2. **Candidates and scoring.** Change `src/renderer/pages/pipeline/geometry.ts`:
   - Add the `early`/`late` curve shapes.
   - Build each line's candidate list (curves that miss every box, and lanes up to three each side).
   - Add a bounding-box check before the segment loop in `crosses`.
   - Score candidates as `400 × crossings` plus the shape cost (0 / 40 / `dist + 80`), ties in
     listed order.
   - Keep today's `ys[0]` fallback so every line gets a route.

   *Check:* `npx vitest run test/auto-arrange.test.ts`. Tests 2 and 4 pass, and the existing
   tests still pass.

3. **Geometric order and the refining pass.** Same file:
   - Sort the lines by the spec's key (source x, port y, target x, entry y, `from`, `output`, `to`)
     instead of edge order.
   - Run the first pass, then one refining pass. In it, free the line's own lane, re-score its
     current pick against all the others, switch only on a strictly lower score, then reserve.
   - Return routes in edge order.

   *Check:* test 3 passes. The whole file passes, including `checkClean`'s lane checks and "crosses
   no more lines in the examples than their hand-placed layouts do". If that last test fails, tune
   the router, not the test.

4. **Comments.** Same file: rewrite the header comment and `routeEdges`'s doc comment to describe
   the candidates, scores, order and refining pass. Keep `entryY`'s comment as it is (entry points
   are unchanged).
   *Check:* the comments match the code.

5. **Docs.**
   - In `docs/USER-GUIDE.md` ("The canvas"), replace the sentence on how lines go round boxes with
     the paragraph in design.md.
   - In `docs/PIPELINE-GRAPHS.md` (the canvas paragraph, around line 341), replace "one curve when it
     misses every other box, otherwise along a free lane … loops go round" with a short line on the
     new candidates and scoring.

   *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

6. **Whole check.**
   - Run `npm run typecheck` and `npm test`. `test/site.test.ts` "draws every sample exactly as
     before…" must pass without editing `test/fixtures/site-diagram-before.ts`.
   - By hand with `npm run dev`: open the largest example pipeline in Edit and drag a box round. The
     lines follow without lag or flicker, and no line crosses another where it needn't.
