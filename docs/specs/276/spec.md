---
issue: 276
type: Feature
risk: low
files_touched:
  - src/renderer/pages/pipeline/GraphCanvas.tsx
  - src/renderer/pages/pipeline/graph.css
  - src/renderer/pages/pipeline/bypass.ts
  - test/bypass.test.ts
  - docs/USER-GUIDE.md
  - docs/PIPELINE-GRAPHS.md
---

# Spec for #276: Pipeline steps turned off look bad

## Goal

A turned-off step on the pipeline canvas stays readable and is clearly marked as off. Where items
skip the step, a read-only **bypass** line shows the way they now go.

The intent's open questions had no answers, so this spec uses the defaults listed in `intent.md`.

## Scope

Part 1, the indicator (must ship):

- Remove the **off** tag (`.gc-offtag`) from the box head.
- Add an **OFF** badge (`.gc-offbadge`) in the box's top-right corner. It is a direct child of the
  box, not of the head, so it isn't dimmed or blurred.
- Move the blur from the whole box to the body: the outputs and their sub-pipeline tags stay
  blurred and dimmed. The head is dimmed and greyed but not blurred, so the title and sub-line can
  be read. The title ends before the badge instead of running under it.

Part 2, the bypass (nice to have; can move to a follow-up without touching part 1):

- Dim and blur the real lines into and out of an off step. They stay real lines: you can still
  select, wire and delete them in Edit.
- Draw a bypass line from each source of an off skip step to where items now go. The line can't be
  selected, isn't saved, and shows in both Edit and Live.

## Non-goals

- No engine, schema or pipeline-file change. `disabled` and `skipOrAsk` stay as they are.
- No bypass for off steps where items wait in Needs you (two or more outputs of their own).
- No count on a bypass line in Live.
- No change to the Inspector's **Turn off this step** toggle or to its "Turned off." note.
- No change to Auto-arrange or to how real lines are routed.

## Behaviour

### The indicator

- Which steps get it: the same as now, `Box.disabled` (`s.disabled && canDisable(s)`). Ask me, Join,
  triggers and sub-pipeline markers never get it.
- The badge reads **OFF** in small uppercase text on a solid chip that contrasts with the panel
  (muted background, normal text colour, 1px border). It sits inside the box at `top: 7px;
  right: 8px`, level with the title row. It doesn't stick out above the box, so it can't collide
  with the Live pills (`.gc-live`, `top: -19px`) or a trigger's countdown.
- Its tooltip is the text the old tag had: "Turned off: items skip it" when `b.skips`, otherwise
  "Turned off: items wait for you here". It carries `data-node={b.id}` and
  `data-testid="off-{id}"` so a press on it acts like a press on the box.
- `.gc-box.off` itself gets no `filter` or `opacity`, because both would carry down to the badge.
  Instead:
  - `.gc-box.off .gc-head`: `opacity: 0.7; filter: grayscale(0.6)`, with no blur.
  - `.gc-box.off .gc-port`: `opacity: 0.55; filter: blur(1.2px) grayscale(0.6)`. This is the old
    look, now on the body only, and it covers the sub-pipeline tags inside the ports.
  - `.gc-box.off .gc-title`: `padding-right: 36px`, so its ellipsis stops before the badge.
  - The box background is toned down (`color-mix(in srgb, var(--panel) 60%, transparent)`) so the
    box still reads as off at a glance.
- Selected (`.gc-box.off.sel`): the head and ports lose their filters and opacity, as the box does
  today. The badge stays.
- Live pills (`.gc-live`) on an off step are not dimmed. Items waiting there in Needs you must stay
  readable.
- The head's hover tip (the step's description) doesn't change.

### The bypass (part 2)

A pure function, `bypasses(p: Pipeline, all: Box[]): Edge[]` in
`src/renderer/pages/pipeline/bypass.ts`, works out the virtual lines. The canvas draws them.

- An **off skip step** is a box with `disabled && skips`. Its skip output `out` is
  `offOutputs(step)[0]`. Its **targets** are the `to` of every edge `e` with `e.from === step.id`
  and `outOf(p, e) === out`. That is the set the engine's `targets()` follows when it routes the
  skipped item (`engine.ts` `skipOrAsk` → `route`).
- For each real edge `e` (from any trigger, step or sub-pipeline marker) whose `to` is an off skip
  step, walk forward:
  - collect the off skip step's targets;
  - a target that is itself an off skip step is replaced by its own targets, and so on;
  - keep a visited set, so a loop made only of off skip steps ends with no bypass for that path;
  - stop at the first target that isn't an off skip step. That includes an off step where items
    wait, because items do go there and wait.
- Each end target `t` gives a virtual edge `{ from: e.from, output: e.output, to: t }`. It leaves
  the same port as the incoming line (`portIndex` already handles edges with no `output`).
- Dropped:
  - `t` is a sub-pipeline marker: lines to markers are never drawn. The off step's output tag still
    shows where items go.
  - `t === e.from`: a loop straight back to the source.
  - The incoming line itself goes to a marker: it is hidden today, so there is nothing to bypass.
  - A real edge already joins the same source port to `t`.
  - Duplicates, compared by `from`, `outOf` and `to`.
- An off skip step whose output isn't wired gives no bypass, because items stop there.
- **Dimmed lines:** every real line into or out of an off step (`Box.disabled`, skip or wait) gets
  the class `off`. That includes its `error` and `needs you` lines. `.gc-wire.off` uses
  `opacity: 0.4; filter: blur(0.8px)`. `.gc-wire.off.sel` drops both, so a selected line is crisp.
  The `.gc-hit` path is unchanged, so the line can still be selected. In Live, a dimmed line keeps
  its count.
- **Drawing:** the bypasses are routed in a second `routeEdges(shown, bypassEdges)` call, separate
  from the real lines. Turning a step off then never moves a real line. Each bypass is drawn as one
  `<path className="gc-wire bypass">` with its own arrowhead marker (`gc-arrow-bypass`). It has no
  `.gc-hit` path and no count, and `data-testid="bypass-{from}:{output}->{to}"`. Its keys use the
  prefix `bypass:` so they can't clash with `edgeKey` of a real line. Bypass curve points join `pts`,
  so the canvas grows to fit them.
- **Look:** dotted, round caps (`stroke-dasharray: 1 5; stroke-linecap: round; stroke-width: 2`) in
  `var(--ok)`. That sets it apart from `bad` (red dashed), `drawing` (accent dashed), `hidden`
  (sub-pipeline colour dashed) and plain lines.
- During a drag the bypasses follow the moved boxes, as real lines do, because both use `shown`.

## Edge cases

| Case | Result |
| --- | --- |
| Off step with one output, wired to B; A → off | Badge "items skip it"; A's line and the off→B line dimmed; bypass A → B |
| Off step with two outputs (e.g. Decide) | Badge "items wait for you here"; its lines dimmed; no bypass |
| Skip output fans out to B and C | Two bypasses, A → B and A → C |
| Skip output not wired | Dimmed lines; no bypass |
| A → off1 → off2 → B, both skip | Bypass A → B only (none to off2) |
| A → off1 (skip) → off2 (waits) | Bypass A → off2 |
| Loop of off skip steps with no way out | No bypass, no hang |
| Off step's output goes to a sub-pipeline | Its tag shows; no bypass line |
| Sub-pipeline marker → off step → B | Bypass marker → B |
| Two sources A1, A2 → off → B | Bypasses A1 → B and A2 → B |
| A already has a real line to B on the same port | No extra bypass |
| Bypass would land on its own source | Dropped |
| Off step selected | Head, ports and badge sharp; lines still dimmed unless selected themselves |
| Live mode | Badge, dimming and bypass all shown; bypass has no count |
| Ask me / Join with `disabled: true` in the file | No badge, no dimming, no bypass (as today: `canDisable`) |

## Tests

- `test/bypass.test.ts` (new, pure, vitest). It builds pipelines with `boxes(p)` and checks
  `bypasses(p, boxes(p))` for every row of the edge-case table:
  - single skip;
  - waits (none);
  - fan-out;
  - unwired;
  - a chain of two;
  - a chain ending at a waiting step;
  - a loop;
  - an output into a sub-pipeline;
  - from a marker;
  - two sources;
  - an existing real edge;
  - a self-loop;
  - Ask me/Join ignored;
  - an edge with no `output` field.

  One case also checks that the end targets for a single off step equal the engine's
  `targets(g, step.id, offOutputs(step)[0])` from `src/core/graph.ts`, the way
  `canvas-model.test.ts` ties the canvas to the engine.
- `test/canvas-model.test.ts` stays green: `boxes()` is unchanged.
- `test/user-guide.test.ts` and `test/doc-links.test.ts` stay green after the guide edit.
- The repo has no DOM render tests for the canvas, so the badge and line styling are checked by
  hand in `npm run dev`:
  - turn a step off and check the title and sub-line can be read and the badge has the right tip;
  - select the step;
  - switch to Live;
  - check a step with pills;
  - check a step in a sub-pipeline frame.
- `npm run typecheck` and `npm test` pass.

## Risks

- **CSS filter inheritance.** If any filter or opacity is left on `.gc-box.off`, the badge and the
  title blur again. The rules must target the head and ports only. Check this by eye.
- **Title width.** The 36px reserved for the badge shortens long titles on off steps (they end in
  …). The full title is still in the inspector.
- **Bypass and engine semantics can drift.** The bypass copies the engine's rule (one own output
  means skip; follow `targets`). The engine-parity test guards it. A future change to `skipOrAsk`
  must update `bypass.ts`.
- **Visual clutter.** A busy graph with many off steps gains extra lines. They are lighter (dotted)
  than real lines, and the second routing pass keeps real lines where they were. Bypasses may cross
  other lines, because the second pass doesn't route around the first pass's lanes. That is
  acceptable for a hint line.
- **Performance.** One more `routeEdges` pass, over only the bypass edges (usually zero to a few).
  Negligible.
