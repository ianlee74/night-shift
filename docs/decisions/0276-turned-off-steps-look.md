# 0276: Turned-off steps look bad (#276)

**What was built.** Two parts on the pipeline canvas (Edit and Live); no engine, schema or file change. *Indicator:* the **off** tag (`.gc-offtag`) inside the box head is gone. An **OFF** badge (`.gc-offbadge`, a direct child of the box, top-right, `data-testid="off-{id}"`) carries the old tooltips ("items skip it" / "items wait for you here"). The blur moved from the whole box to the ports; the head is dimmed and greyed but sharp, the title has `padding-right: 36px`, the box background is toned down, and a selected off step shows normally. *Bypass:* `bypasses(p, all)` in `src/renderer/pages/pipeline/bypass.ts` follows the engine's `skipOrAsk` routing for an off skip step's one output, walks chains of off skip steps with a visited set, and stops at a step that is on or an off step that waits. `GraphCanvas.tsx` dims real lines into and out of any off step (`.gc-wire.off`, still selectable, counts kept) and draws bypasses in a second `routeEdges` pass as dotted green paths with their own arrowhead, no hit path, no count. Docs: USER-GUIDE ("Turning a step off"), PIPELINE-GRAPHS. Tests: 16 cases in `test/bypass.test.ts`, one tying end targets to the engine's `targets()`.

**Decisions taken** (the intent's open questions went unanswered, so these are the assumed defaults):
- The badge sits inside the box, not above it, so it can't collide with Live pills or a trigger countdown. `.gc-box.off` has no filter or opacity, because either would carry down to the badge.
- Bypass only for off steps that items skip (one own output). Steps that wait in Needs you get none: there's no single path.
- One bypass per incoming line and per end target, leaving the source's own port. Dropped: targets that are sub-pipeline markers (the output tag already shows them), self-loops, lines that duplicate an existing real edge, and duplicates.
- A line whose source is itself an off skip step yields no bypass; the first step's bypass already passes over it (found when the chain test failed).
- Bypasses show in both Edit and Live with no count; real lines keep counts because items still pass through as a skipped run.
- A separate routing pass, so turning a step off never moves a real line, at the cost that bypasses may cross other lines.

**Alternatives turned down:**
- Keeping the tag in the head or blurring the whole box: it hid or squeezed the title, which was the bug.
- Removing or hiding the real lines of an off step: they must stay editable; they're only dimmed.
- Making the bypass a saved or editable edge: it's a guide derived from the graph, so it's computed on render.
- Drawing a bypass into a sub-pipeline marker: lines to markers are never drawn.

**Notes:** `npm run typecheck` and `npm test` passed (1557 tests). The manual visual checks in `npm run dev` weren't run, so the CSS look is unchecked by eye. The first build commit also holds `bypass.ts` and its test, so reverting the bypass needs the second commit plus those two files.
