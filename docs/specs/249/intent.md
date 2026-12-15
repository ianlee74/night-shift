# Intent for #249: Add pipeline action icons

This is the intent comment as posted on the issue. **Nobody has answered its open questions yet**,
so they are still listed as open below. The defaults this spec uses until they are answered are
under "Working assumptions". They are not agreed answers.

## Summary

Show each pipeline box's kind icon on the canvas, using the same glyph as the Add panel (the
"action toolbar"). Before building it, produce mockups of two placements and let the owner choose:

1. **Option A:** a small icon in the upper-right corner of the box's title bar (`gc-head`).
2. **Option B:** a larger icon on the left side of the box's body.

## Type and rationale

Feature. It adds a visual cue to the canvas. Nothing is broken today: boxes show only the title and
a sub line such as "Action · github/comment", so you have to read the text to tell kinds apart.

## Problem or goal

Make step kinds recognisable at a glance and consistent with the Add panel. The glyphs already
exist: `STEP_KINDS[].glyph` (Decide ◆, AI Work ✦, Action ➤, Monitor ◷, Ask me ?, Join ⋈, Wait ◔)
and `TRIGGER_TOOL.glyph` (↯). On the pipeline page only the Add panel uses them. The issue's first
deliverable is the mockups, not the code.

## Affected areas

- `src/renderer/pages/pipeline/types.ts`: the `STEP_KINDS` and `TRIGGER_TOOL` glyphs.
- `src/renderer/pages/pipeline/AddTools.tsx`: how the Add panel renders them (`pc-tool-glyph`).
- `src/renderer/pages/pipeline/boxes.ts`: the `Box` model needs the glyph.
- `src/renderer/pages/pipeline/GraphCanvas.tsx`: the box markup.
- `src/renderer/pages/pipeline/geometry.ts`: `W=200`, `HEAD=30`, `ROW=20`.
- `src/renderer/pages/pipeline/graph.css`: the box styles.
- `docs/USER-GUIDE.md`: describe the icons once they are built.

## Acceptance hints

- Mockups of both placements are shown to the owner, and building waits for their choice.
- Each box shows the glyph that matches its kind in the Add panel, taken from one shared source.
- The icon doesn't crowd the title, the "off" tag or the sub line. It doesn't overlap port labels,
  port dots or live pills.
- It works in Edit and Live, and on turned-off and selected boxes.
- The user guide mentions the icons.
- `npm run typecheck` and `npm test` pass.

## Open questions (unanswered)

1. **Option A or Option B?** This is the gate. Nothing is built until the owner picks one.
2. Does "each action" mean every step kind, or only Action steps?
3. Do trigger boxes get the ↯ icon too?
4. What form should the mockups take?
5. For Option B, should a box grow so a one-output box has room for the larger icon?
6. Should the icon have a tooltip naming the kind?

## Working assumptions (until answered)

- **Q2:** every step kind. The issue says "use the same icons that are in the action toolbar", and
  that toolbar (the Add panel) has one per kind.
- **Q3:** yes, triggers get ↯, as in the Add panel and the Assistant's diagrams.
- **Q4:** text mockups drawn to scale in `design.md`, reviewed on this spec's pull request. If they
  aren't enough, build step 1 makes a static HTML page that uses the real `graph.css` (see
  `plan.md`).
- **Q5:** no. A one-output box's body is 26px tall, and an 18px icon fits in it, so no box changes
  size.
- **Q6:** yes. The tooltip names the kind ("Action"). In Option A it sits on the icon itself, so it
  doesn't take over the header's description tooltip.
