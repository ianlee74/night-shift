# Plan for #249: Add pipeline action icons

1. **Gate: the owner has chosen.** Read the reviews and comments on this spec's pull request and on
   issue #249. Go on only if the owner has picked Option A or Option B. If they asked for rendered
   mockups instead of the text ones, build a static page,
   `docs/specs/249/mockups.html`, that links `src/renderer/pages/pipeline/graph.css` and draws both
   options with the real `gc-box`/`gc-head`/`gc-port` classes for the states in `design.md`. Then
   stop and wait for a choice. Apply any answers to the open questions in `intent.md` (every kind,
   triggers, tooltip, box growth). If the owner wants a box to grow, re-assess the risk as medium
   first (see `spec.md` Risks). *Check:* a written choice exists.

2. **One source for glyphs.** In `src/renderer/pages/pipeline/types.ts` add
   `glyphOf(kind: string, trigger: boolean): string`, which returns `TRIGGER_TOOL.glyph` for
   triggers, `STEP_KINDS[].glyph` for known kinds, and "•" otherwise. In
   `src/renderer/pages/pipeline/diagram-model.ts`, use it in place of the hardcoded "↯" and of
   `kindOf(...)?.glyph ?? "•"`. *Check:* `npm test` passes unchanged, and the Assistant's diagrams
   look the same.

3. **Box model.** In `src/renderer/pages/pipeline/boxes.ts` add `glyph` and `kindLabel` to `Box`,
   and fill them for triggers ("Trigger" or "Schedule") and steps (`STEP_KINDS[].label`). Add the
   cases listed in `spec.md` "Tests" item 1 to `test/canvas-model.test.ts`. *Check:*
   `npx vitest run test/canvas-model.test.ts`.

4. **Draw the icon (chosen option only).** In `src/renderer/pages/pipeline/GraphCanvas.tsx` add the
   `gc-icon` span with `data-node`, `data-testid="icon-<id>"`, `aria-hidden` and `title`. For A, put
   it inside `gc-head`. For B, make it a child of `gc-box`, before the ports. In
   `src/renderer/pages/pipeline/graph.css` add `.gc-icon` (colour `var(--soft)`, accent when
   `.gc-box.sel`). Then add the option's own rules: for A, `.gc-head { position: relative }`, the
   icon at the top right and `.gc-title { padding-right: 16px }`; for B, the icon at
   `left: 10px; top: 33px` and `.gc-port { padding-left: 36px }`. Leave `geometry.ts` unchanged.
   *Check:* `npm run dev`, then go through each state in `design.md` in Edit and Live.

5. **E2E.** In `e2e/graph-smoke.mjs`, check that `icon-<id>` exists for a trigger and a step and
   holds the right glyph. For B, also check that the icon's box is inside the node and clear of the
   first port's dot. *Check:* `npm run e2e`, where Electron can run.

6. **User guide.** In `docs/USER-GUIDE.md`, section "The canvas", add the sentence for the chosen
   option from `design.md`. *Check:* `npx vitest run test/user-guide.test.ts test/doc-links.test.ts`.

7. **Finish.** Run `npm run typecheck` and `npm test`, fix anything they report, and commit.
