# 0249: Pipeline action icons (#249)

**Status:** mockups built; the icon itself is not built yet. It waits for the owner to choose A or B.

**What was built.** `docs/mockups-249/mockups.html`, a static page that links the app's real `styles.css` and `graph.css` and draws boxes with the real `gc-box`, `gc-head` and `gc-port` classes. Each state is shown three ways at 1:1: today (no icon), Option A (13px icon at the top right of the title bar) and Option B (18px icon on the left of the body). The states are one output, a Decide with a long title and many outputs, the `error` and `needs you` rows, a long port label, a trigger with its countdown, turned off, turned off and selected, selected, flagged, and busy with live pills. A table shows every kind's glyph, and a checkbox switches to the light theme. No app code, tests or user guide changed. The page has not been opened in a browser yet.

**Decisions taken (they apply to whichever option is chosen):**
- Glyphs come from one source: `STEP_KINDS[].glyph` and `TRIGGER_TOOL.glyph` in `types.ts`, through a `glyphOf(kind, trigger)` helper that `boxes.ts` and `diagram-model.ts` will share. An unknown kind shows "•". Reason: the canvas must match the Add panel, and the Assistant's diagrams must not drift from it.
- Every step kind gets an icon, and triggers get ↯. The issue says "the same icons that are in the action toolbar", and that toolbar has one per kind. This is a working assumption the owner has not confirmed.
- No box grows. A one-output body is 26px, so an 18px icon fits. Changing `heightOf` would affect layout, routing, `entryY`, `NewPipeline.tsx` and the diagrams, which would make this a medium-risk change.
- The icon has the kind as its tooltip and carries `data-node`, so pressing it selects or drags the box and never starts a line. It uses the `--soft` colour, or `--accent` when the box is selected, and it dims with a turned-off box.
- Option A reserves 16px of the title, which then ends in "…". Option B indents port rows 36px, so a port label has 152px instead of 188px.
- The mockups are a rendered HTML page because the owner asked for a realistic render instead of the text drawings in the spec.

**Alternatives turned down:**
- Building both options behind a setting. The issue asks for one, chosen by the owner.
- Building before the owner chooses. The issue explicitly says to wait.
- SVG icons or a colour per kind. Both are out of scope, and the Unicode glyphs already match the Add panel.
- Putting the mockups in `docs/specs/249/` as the plan said. The build was told not to edit files under `docs/specs/`, so they went in `docs/mockups-249/`.

**Still open:** A or B, whether only Action steps should get icons, triggers, the tooltip, and box growth.
