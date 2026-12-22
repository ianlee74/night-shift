# Plan for #329

Build these steps in order. Run `npm run typecheck` and `npm test` before each commit.

1. **Pure clipboard helpers.**
   - Files: new `src/renderer/pages/pipeline/clipboard.ts`.
   - Write `copyIds`, `fragmentOf`, `fragmentText`, `readFragment` and `pasteFragment` as in
     spec.md.
   - They reuse:
     - `frameIds`, `selIds` and `boxesIn`'s overlap test from `selection.ts`;
     - `freshId`, `subsOf`, `subColor` and `STEP_KINDS` from `types.ts`;
     - `snap`, `W` and `boxHeight` from `geometry.ts`;
     - `boxes` from `boxes.ts`.
   - Use relative imports with `.js` extensions, as `selection.ts` does.
   - No React and no DOM.
   - Check: `npm run typecheck`.

2. **Tests for the helpers.**
   - Files: new `test/canvas-clipboard.test.ts`.
   - Cover every case in spec.md's "Tests that prove it": three linked steps, same and other
     pipeline, ids, placement, references, sub-pipelines, triggers, clipboard text, purity, and the
     Cut-then-Paste round trip.
   - Check: `npx vitest run test/canvas-clipboard.test.ts` passes, and so does
     `test/canvas-selection.test.ts`, which is unchanged.

3. **Keyboard copy, cut and paste on the canvas.**
   - Files: `src/renderer/pages/Pipelines.tsx`.
   - Next to the Delete/Backspace effect, add one effect with `copy`, `cut` and `paste` listeners
     on `document`. Its dependencies are `[mode, sel, modal, upgrading, p]`.
   - Use a shared `skip(ev)` with the Delete key's target list, plus the text-selection check for
     copy and cut.
   - Paste calls `setDraft(pasteFragment(p, f).pipeline)`, then `setSel(selOf(ids, kindOf))`, then
     scrolls into view in `requestAnimationFrame`.
   - Notes go through `act.setDone`, errors through `act.setError` (with the exact texts in
     spec.md).
   - Lift the `kindOf` lambda the cleanup effect uses into a small helper, so both use it.
   - Check: `npm run typecheck`. Then, by hand (`npm run dev`):
     - copy and paste three linked steps in one pipeline, then into another;
     - Ctrl+C/V in a **Name** field and in the Assistant still copy and paste text;
     - in Live mode, nothing happens;
     - **Discard** removes a paste.

4. **Buttons in the multi-box inspector.**
   - Files: `src/renderer/pages/Pipelines.tsx`.
   - In Edit mode, add **Copy N boxes** (`copy-boxes`) and **Cut N boxes** (`cut-boxes`) before
     **Delete N boxes**.
   - Both use `copy()` from `lib.ts`. Cut removes the boxes only when the copy worked.
   - Change the hint line to the text in design.md, with ⌘ on a Mac.
   - Check: by hand, **Copy N boxes** then Ctrl+V pastes. **Cut N boxes** removes them, and Ctrl+V
     brings them back.

5. **Docs.**
   - Files: `docs/USER-GUIDE.md`, `docs/SPEC.md`.
   - In the guide's Edit list, add the **Copy and paste** bullet after **Select several**, and
     update the **Select several** bullet to name the new buttons (text in design.md).
   - In **Sub-pipelines**, add one sentence: copying a marker brings its frame.
   - In `docs/SPEC.md`, add a short paragraph near "Field offers in the editor":
     - the fragment format (`nightShift: "pipeline-fragment"`, `version: 1`, the four lists);
     - that `clipboard.ts` is UI only and the engine never sees fragments.
   - Check: `npx vitest run test/user-guide.test.ts test/doc-links.test.ts` passes.

6. **Finish.**
   - Run `npm run typecheck` and `npm test`. Both must pass.
   - Go through the by-hand list in spec.md once more, on Windows and on macOS if one is available
     (the shortcut events are the main risk).
