import { describe, expect, it } from "vitest";
import { outputsOf as engineOutputs, Step } from "../src/core/graph.js";
import { boxes } from "../src/renderer/pages/pipeline/boxes.js";
import { mergeDescriptions } from "../src/renderer/pages/pipeline/merge-descriptions.js";
import { freshId, glyphOf, outputsOf as canvasOutputs, STEP_KINDS, TRIGGER_TOOL, type Pipeline } from "../src/renderer/pages/pipeline/types.js";
import { HEAD, heightOf, ROW } from "../src/renderer/pages/pipeline/geometry.js";

/**
 * The canvas draws a port per output, so its outputsOf must match the engine's exactly: a port the
 * engine doesn't know would let a line be drawn that never carries an item. (Replaces the old Flow
 * layout test, whose four-column drawing is gone.)
 */
const steps: unknown[] = [
  { id: "t1", name: "AI triage", kind: "decision", method: "ai", prompt: "x", outputs: ["bug", "question"] },
  { id: "t2", name: "Rule triage", kind: "decision", method: "rule", rules: [{ if: "item.title contains 'x'", then: "x" }, { if: "true", then: "y" }], else: "other" },
  { id: "t3", name: "Code triage", kind: "decision", method: "code", code: { script: "return 'a'" }, outputs: ["a", "b"] },
  { id: "b1", name: "Build", kind: "build", mode: "text", prompt: "x" },
  { id: "b2", name: "Build with extra", kind: "build", mode: "text", prompt: "x", outputs: ["unsure"] },
  { id: "a1", name: "Reply", kind: "action", function: "reply-to-source", input: { text: "hi" } },
  { id: "m1", name: "Monitor", kind: "monitor", connector: "gh", tool: "pr", input: {}, everySec: 600, rules: [{ if: "result.merged", then: "merged" }] },
  { id: "q1", name: "Ask", kind: "ask", question: "go?", outputs: ["yes", "no"] },
  { id: "j1", name: "Join", kind: "join" },
  { id: "w1", name: "Wait", kind: "wait", waitSec: 60 },
];

describe("canvas model", () => {
  for (const raw of steps) {
    const r = raw as { id: string; kind: string };
    it(`draws the engine's outputs for ${r.kind} ${r.id}`, () => {
      const parsed = Step.safeParse(raw);
      expect(parsed.success, parsed.success ? "" : JSON.stringify(parsed.error.issues)).toBe(true);
      expect(canvasOutputs(raw as never)).toEqual(engineOutputs(parsed.data!));
    });
  }

  it("carries a step's description (trimmed) to its box, and none for triggers or blanks", () => {
    const p = {
      id: "p",
      name: "p",
      running: false,
      retries: [],
      edges: [],
      triggers: [{ id: "t", kind: "connector" }],
      steps: [
        { id: "a", name: "A", kind: "ask", description: "  Asks you.  " },
        { id: "b", name: "B", kind: "join", description: "  " },
      ],
    } as unknown as Pipeline;
    const b = boxes(p);
    expect(b.find((x) => x.id === "a")!.description).toBe("Asks you.");
    // Without one, a step or trigger shows text written from its settings.
    expect(b.find((x) => x.id === "b")!.description).toContain("Waits for side-by-side branches");
    expect(b.find((x) => x.id === "t")!.description).toContain("Watches");
  });

  it("gives every box the Add panel's glyph for its kind, triggers ↯, and markers none", () => {
    const p = {
      id: "p",
      name: "p",
      running: false,
      retries: [],
      edges: [],
      triggers: [{ id: "t", kind: "connector" }],
      steps: steps.map((s) => ({ ...(s as object), name: "x" })),
      subpipelines: [{ id: "errs", name: "Errors" }],
    } as unknown as Pipeline;
    const b = boxes(p);
    for (const s of steps as { id: string; kind: string }[]) {
      const k = STEP_KINDS.find((x) => x.kind === s.kind)!;
      expect(b.find((x) => x.id === s.id)).toMatchObject({ glyph: k.glyph, kind: k.label });
    }
    expect(b.find((x) => x.id === "t")).toMatchObject({ glyph: TRIGGER_TOOL.glyph, kind: "Trigger" });
    expect(b.find((x) => x.id === "errs")!.glyph).toBeUndefined();
    expect(glyphOf("nope")).toEqual({ glyph: "•", label: "nope" });
  });

  it("keeps box heights to the header and its output rows (the icon sits in the header)", () => {
    expect(heightOf(1)).toBe(HEAD + ROW + 6);
    expect(heightOf(2)).toBe(HEAD + 2 * ROW + 6);
    expect(heightOf(4)).toBe(HEAD + 4 * ROW + 6);
  });

  it("merges a description that landed in the saved pipeline into a dirty draft only when the draft has none and didn't clear one", () => {
    const mk = (d?: string, name = "A") => ({ id: "p", name: "p", running: false, retries: [], edges: [], triggers: [], steps: [{ id: "a", name, kind: "ask", ...(d ? { description: d } : {}) }] }) as unknown as Pipeline;
    // a fill lands while dirty
    expect(mergeDescriptions(mk(undefined, "Edited"), mk(), mk("Filled.")).steps[0]!.description).toBe("Filled.");
    // the user cleared one that was saved: not refilled
    expect(mergeDescriptions(mk(), mk("Old."), mk("Newer.")).steps[0]!.description).toBeUndefined();
    // the draft has its own
    expect(mergeDescriptions(mk("Mine."), mk(), mk("Filled.")).steps[0]!.description).toBe("Mine.");
    // nothing to merge returns the draft itself
    const d = mk();
    expect(mergeDescriptions(d, mk(), mk())).toBe(d);
  });

  it("numbers a fresh id past the ones taken by steps and triggers", () => {
    const p = { id: "p", name: "p", running: false, retries: [], edges: [], triggers: [{ id: "build", kind: "connector" }], steps: [{ id: "build-2", name: "b", kind: "build" }] } as unknown as Pipeline;
    expect(freshId(p, "build")).toBe("build-3");
    expect(freshId(p, "ask-me")).toBe("ask-me");
  });
});
