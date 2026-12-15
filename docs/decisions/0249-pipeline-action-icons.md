# 0249: Pipeline action icons (#249)

**Status:** built. The owner chose Option B (a larger icon in the box's body) from the mockups in `docs/mockups-249/mockups.html`, after asking for it 50% larger and in the lower-left corner.

**What was built.** Every trigger and step box on the canvas shows its kind's glyph in its lower-left corner: a 28px icon, 8px from the left and bottom edges, named on hover. Sub-pipeline markers have none (they are already an arrow). The user guide's canvas section describes it.

**Decisions:**
- Glyphs come from one source: `glyphOf(kind, trigger)` in `types.ts` reads `STEP_KINDS[].glyph` and `TRIGGER_TOOL.glyph`, so the canvas, the Add panel and the Assistant's diagrams can't drift. An unknown kind shows "•".
- Every step kind gets an icon, and triggers get ↯, as in the Add panel.
- Boxes grow downwards when they need to: `heightOf` never goes below header + 7px gap + icon + 8px (73px), so one- and two-output boxes are taller. It lives in `geometry.ts`, so the canvas, Auto-arrange, selection, frames and the diagrams all agree.
- Port rows start 42px in, clear of the icon, so a long port label is cut a little sooner.
- The icon carries `data-node`, so pressing it selects or drags the box and never starts a line. It uses `--soft`, `--accent` on a selected box, and dims with a turned-off box.

**Alternatives turned down:**
- Option A (a small icon at the top right of the title bar): the owner preferred B.
- Keeping box sizes and squeezing the icon into a 26px body: it touched the header.
- SVG icons or a colour per kind: out of scope; the Unicode glyphs already match the Add panel.

**Process note:** the SDLC build first merged only the mockups and its `Closes #249` closed the issue before the owner had chosen; it was reopened and built by hand.
