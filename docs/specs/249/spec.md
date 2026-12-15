---
issue: 249
type: Feature
risk: low
files_touched:
  - src/renderer/pages/pipeline/types.ts
  - src/renderer/pages/pipeline/boxes.ts
  - src/renderer/pages/pipeline/diagram-model.ts
  - src/renderer/pages/pipeline/GraphCanvas.tsx
  - src/renderer/pages/pipeline/graph.css
  - test/canvas-model.test.ts
  - e2e/graph-smoke.mjs
  - docs/USER-GUIDE.md
---

# Spec for #249: Add pipeline action icons

## Goal

Each box on a pipeline's canvas shows its kind's icon, the same glyph the **Add** panel shows for
that kind. Then you can tell a Decide from an Action or a Wait without reading the sub line.

**This spec has a gate.** The issue asks for mockups of two placements and says nothing is built
until the owner chooses one:

- **Option A (head):** a small icon in the upper-right corner of the box's title bar.
- **Option B (body):** a larger icon on the left side of the box's body.

Both options are drawn to scale in `design.md`. The owner picks A or B on this spec's pull request,
and the build follows only the chosen option. The rest of this spec applies to both. Where they
differ, it says so.

## Scope

- Every step kind gets its icon: Decide ◆, AI Work ✦, Action ➤, Monitor ◷, Ask me ?, Join ⋈,
  Wait ◔. Trigger boxes (connection and schedule) get ↯. This is a working assumption; see
  `intent.md` Q2 and Q3.
- One source for the glyphs: `STEP_KINDS[].glyph` and `TRIGGER_TOOL.glyph` in
  `src/renderer/pages/pipeline/types.ts`. A small helper there, `glyphOf(kind: string, trigger:
  boolean)`, returns the glyph. It returns "•" for an unknown kind, which matches
  `diagram-model.ts` today.
- `Box` in `boxes.ts` gets a `glyph: string` and a `kindLabel: string` ("Action", "Trigger",
  "Schedule"), both filled from that helper and `STEP_KINDS[].label`.
- `diagram-model.ts` uses the same helper instead of its hardcoded "↯" and its local
  `kindOf(...)?.glyph ?? "•"`. The output stays the same, so the Assistant's diagrams and the
  website's diagrams don't change.
- `GraphCanvas.tsx` draws the icon in the chosen place, and `graph.css` styles it.
- `docs/USER-GUIDE.md`, section "The canvas", says that each box shows its kind's icon, the same as
  in the Add panel, and where it sits.

## Non-goals

- The other option. Only the chosen one is built; there is no setting to switch between them.
- New icons, SVG icon sets or colours per kind. The glyphs stay the Unicode characters they are now.
- Changing box size, `geometry.ts`, Auto-arrange (`layout.ts`) or line routing. Neither option
  grows a box (`intent.md` Q5).
- The Assistant's diagrams (`PipelineDiagram.tsx`) and the website's diagrams. They already show
  the glyph before the name.
- The Add panel itself.

## Behaviour

### Shared by both options

- The icon is a `<span className="gc-icon">` holding `b.glyph`. It has `data-node={b.id}` like its
  siblings, so a press on it selects and drags the box the same way a press on the title does. It
  has `data-testid={`icon-${b.id}`}` and `aria-hidden="true"`, as in the Add panel, and
  `title={b.kindLabel}` as its tooltip.
- Its colour is `var(--soft)`, the Add panel's glyph colour. On a selected box it is
  `var(--accent)`.
- It is shown in both **Edit** and **Live**.
- A turned-off box keeps its icon, blurred and dimmed with the rest of the box by the existing
  `.gc-box.off` filter. A selected turned-off box shows it sharp, as it does the rest.
- A box with a kind the page doesn't know shows "•".
- The drop ghost shown while you drag a kind from the Add panel shows no icon.
- Live pills and the trigger countdown sit above the box (`top: -19px`) and are not affected.

### Option A: in the head, upper right

- The icon is placed absolutely inside `.gc-head` (which gets `position: relative`): `top: 3px;
  right: 8px`, 13px font, line-height 14px. That puts it level with the title line.
- `.gc-title` gets `padding-right: 16px`, so a long title ends in "…" before the icon and never runs
  under it. The sub line is on the second row and keeps its full width.
- The "off" tag stays where it is now; the icon doesn't move it.
- The header's tooltip (`title={b.description}`) still shows when you hover the title or the sub
  line. Hovering the icon shows the kind instead.

### Option B: in the body, on the left

- The icon is a child of `.gc-box`, placed absolutely: `left: 10px; top: 33px` (HEAD + 3), 18px
  font, `width: 20px`, line-height 20px, centred. In a one-output box the body is 26px tall (from
  `heightOf`: 30 + 20 + 6 = 56), so an icon 20px tall fits with 3px to spare above and below. In a
  box with more outputs it sits level with the first output row.
- Port rows (`.gc-port`) get `padding-left: 36px`, so a long port label ends in "…" before the icon
  instead of running under it. A label now has 152px (200 − 36 − 12) instead of 188px.
- No box grows. Port dots, `portY`, `entryY` and the routes are unchanged.

## Edge cases

- Long title (both options): it ends in "…" before the icon.
- Long port label (Option B): it ends in "…" before the icon. Option A doesn't touch port rows.
- A box with many outputs (a Decide with five), or with the built-in `error` and `needs you` rows
  (Option B): the icon is on the first row only.
- A turned-off box with the "off" tag (Option A): the tag and the icon don't overlap. The tag is in
  the flow and the icon is in the reserved right padding.
- A trigger box: the dashed border, the ↯ icon, and the countdown above it, which is unchanged.
- A flagged box (red border from a problem): the icon is unchanged.
- Dragging a box by its icon moves the box, and clicking the icon selects it, in both options. A
  press on the icon never starts a line; only the dots do that.
- An unknown or future kind shows "•" rather than nothing, and doesn't break the page.

## Tests that prove it

The repo has no React component-render tests, so the markup is checked by the e2e smoke test.

1. **`test/canvas-model.test.ts`** (new cases):
   - For each entry in `STEP_KINDS`, `boxes()` on a pipeline with one step of that kind gives
     `glyph === entry.glyph` and `kindLabel === entry.label`.
   - A connection trigger and a schedule trigger both give `glyph === TRIGGER_TOOL.glyph`.
   - A step with an unknown kind gives "•".
   - `boxesOfPipeline` (in `diagram-model.ts`) still gives "↯" for a trigger and each kind's glyph
     for steps, which guards the switch to the shared helper.
2. **`e2e/graph-smoke.mjs`:** on the existing sample canvas, `icon-<id>` exists for a trigger and a
   step, and its text is the expected glyph. For Option B, it also checks that the icon's bounding
   box lies inside the node's bounding box and doesn't overlap the first port's dot.
3. **`test/user-guide.test.ts`** and **`test/doc-links.test.ts`** still pass after the guide edit.
4. `npm run typecheck` and `npm test` pass. `npm run e2e` passes where it can run.
5. A manual check in the app, against the states listed in `design.md`, in Edit and in Live.

## Risks

- **Choosing without the owner.** The issue says to build only after the owner picks. Mitigation:
  `plan.md` step 1 stops unless a choice is recorded on the pull request or the issue.
- **Crowding (Option A).** The header is 30px tall with two text lines. Reserving 16px takes about
  two characters off a title before it ends in "…".
- **Shorter port labels (Option B).** Labels lose 36px, so names like `needs_changes` may be cut
  short sooner. Hovering doesn't show a port label's full text today.
- **Glyph rendering.** ⋈ and ◷ come from whatever font the system falls back to, and may sit a pixel
  high or low next to the 12.5px title. That's only cosmetic, and the Add panel already looks the
  same way.
- **Growing a box was considered and rejected.** Making a one-output box taller for Option B would
  change `heightOf`, which `layout.ts`, `routeEdges`, `entryY`, `NewPipeline.tsx` and
  `diagram-model.ts` all use. That would make this change medium risk. It is out of scope unless
  the owner asks for it (Q5).
- Otherwise the risk is low: the change touches only how a box is drawn, plus one model field.
