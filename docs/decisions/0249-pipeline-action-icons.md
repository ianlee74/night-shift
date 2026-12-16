# 0249: Pipeline action icons (#249)

**Status:** built as Option A. Option B (a 28px icon in the lower-left of the body) shipped first in #277; after using it, the owner switched to Option A, the smaller icon in the header, from the mockups in `docs/mockups-249/mockups.html`.

**What was built.** Every trigger and step box on the canvas shows its kind's glyph centred in the top-right corner of its header: a 15px icon, 7px from the top and right edges (so it sits on the header's middle line), named on hover. A first cut put a 13px icon on the title line; the owner found it off-centre and picked this from a mockup of three placements. Sub-pipeline markers have none (they are already an arrow). The user guide's canvas section describes it.

**Decisions:**
- Glyphs come from one source: `glyphOf(kind, trigger)` in `types.ts` reads `STEP_KINDS[].glyph` and `TRIGGER_TOOL.glyph`, so the canvas, the Add panel and the Assistant's diagrams can't drift. An unknown kind shows "•".
- Every step kind gets an icon, and triggers get ↯, as in the Add panel.
- No box changes size: the icon sits in the header, so `heightOf` and Auto-arrange are as they were before #277. The title reserves 20px and ends in "…" sooner.
- On a turned-off box the **Off** badge moves left of the icon (`right: 28px`), on the same middle line, and the title reserves 58px for both.
- The icon carries `data-node`, so pressing it selects or drags the box and never starts a line. It uses `--soft`, `--accent` on a selected box, and dims with a turned-off box.

**Alternatives turned down:**
- Option B (a larger icon in the lower-left of the body): built first, then dropped by the owner. It needed taller one- and two-output boxes and pushed port labels 42px in.
- SVG icons or a colour per kind: out of scope; the Unicode glyphs already match the Add panel.

**Process note:** the SDLC build first merged only the mockups and its `Closes #249` closed the issue before the owner had chosen; it was reopened and built by hand.
