# Plan for #276: Pipeline steps turned off look bad

Steps 1–3 are the indicator and can ship by themselves. Steps 4–7 add the bypass. If the bypass is
cut, skip 4–7 and leave out its line in the guide in step 3.

1. **Badge instead of the tag** (`src/renderer/pages/pipeline/GraphCanvas.tsx`).
   - Delete the `gc-offtag` span from `.gc-head`.
   - After the head, as a direct child of `.gc-box`, render
     `{b.disabled && <span className="gc-offbadge" data-node={b.id} data-testid={`off-${b.id}`} title={b.skips ? "Turned off: items skip it" : "Turned off: items wait for you here"}>Off</span>}`.
   - Check: `npm run typecheck`.

2. **Move the blur to the body** (`src/renderer/pages/pipeline/graph.css`).
   - Replace the `.gc-box.off`, `.gc-box.off .gc-head`, `.gc-box.off.sel` and `.gc-offtag` rules
     with these:
     - `.gc-box.off` background only;
     - `.gc-box.off .gc-head` gets opacity 0.7 and grayscale, no blur;
     - `.gc-box.off .gc-port` gets opacity 0.55 and blur(1.2px) grayscale(0.6);
     - `.gc-box.off .gc-title` gets padding-right 36px;
     - `.gc-box.off.sel .gc-head, .gc-box.off.sel .gc-port` get `filter: none; opacity: 1`;
     - `.gc-offbadge` is absolute at top 7px, right 8px, uppercase 10px, `line-height: 14px`,
       padding 0 5px, radius 7px, `background: var(--raised)`, `border: 1px solid var(--border)`,
       full-strength text, `pointer-events: auto`.
   - Check by hand with `npm run dev`. Turn a step off:
     - the title and sub-line are sharp;
     - **OFF** shows top-right with the right tip;
     - the outputs are blurred;
     - selecting the step makes it all sharp;
     - in Live, the pills sit above the box and don't touch the badge;
     - dragging the box by its badge moves it.

3. **Guide and graph doc** (`docs/USER-GUIDE.md`, `docs/PIPELINE-GRAPHS.md`).
   - In "Turning a step off", replace "blurred and dimmed in the designer, with an **off** tag" with
     the text in `design.md`.
   - Add one sentence about the bypass line, unless steps 4–7 are cut.
   - In `PIPELINE-GRAPHS.md`, under "Turning a step off", add that the canvas draws a read-only
     bypass for skip steps.
   - Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

4. **Bypass model** (new `src/renderer/pages/pipeline/bypass.ts`).
   - Write `export function bypasses(p: Pipeline, all: Box[]): Edge[]` as `spec.md` describes:
     - off skip steps come from `Box.disabled && Box.skips`;
     - the skip output is `offOutputs(step)[0]`;
     - targets are the edges with `outOf(p, e) === out`;
     - walk chains with a visited set;
     - drop marker targets, self-loops, incoming lines to markers, existing real edges and
       duplicates.
   - Use only `./types.js` and `./boxes.js` imports (with `.js` extensions).
   - Check: `npm run typecheck`.

5. **Tests for the model** (new `test/bypass.test.ts`).
   - Cover every row of the spec's edge-case table.
   - Add the engine-parity case against `targets` from `src/core/graph.js`.
   - Check: `npx vitest run test/bypass.test.ts`.

6. **Draw the bypass and dim the real lines** (`GraphCanvas.tsx`, `graph.css`).
   - In `GraphCanvas`, compute
     `const offIds = new Set(all.filter((b) => b.disabled).map((b) => b.id))` and
     `const byp = routeEdges(shown, bypasses(pipeline, all))`.
   - Add `byp`'s curve points to `pts`.
   - On each real `.gc-wire`, add the class `off` when `offIds.has(e.from) || offIds.has(e.to)`.
     Leave `.gc-hit` alone.
   - Add a second `<marker id="gc-arrow-bypass">` whose path has the class `gc-arrowhead bypass`.
   - Render a `<g>` of `byp` paths: class `gc-wire bypass`, key `bypass:${edgeKey(e)}`,
     `data-testid={`bypass-${edgeKey(e)}`}`, `markerEnd="url(#gc-arrow-bypass)"`, no hit path,
     no count.
   - Add CSS:
     - `.gc-wire.off` gets opacity 0.4 and blur(0.8px);
     - `.gc-wire.off.sel` gets `opacity: 1; filter: none`;
     - `.gc-wire.bypass` is dotted `var(--ok)` with width 2;
     - `.gc-arrowhead.bypass` uses `fill: var(--ok)`.
   - Update the doc comment at the top of `GraphCanvas.tsx` to mention the badge and bypass lines.
   - Check by hand with `npm run dev`:
     - A → off → B shows a dotted green A → B line;
     - clicking it selects nothing;
     - the dimmed lines can still be selected and deleted;
     - a Decide step turned off shows no bypass;
     - a chain of two off steps shows one bypass;
     - Live shows the bypass with no number;
     - turning the step back on removes the bypass, and the real lines don't move.

7. **Finish.**
   - Run `npm run typecheck` (node and web) and `npm test`, and fix anything that fails.
   - Commit the indicator (steps 1–3) and the bypass (steps 4–6) as separate commits, so the bypass
     can be reverted alone.
