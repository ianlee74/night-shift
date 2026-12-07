import { describe, expect, it } from "vitest";
import { outputsOf as engineOutputs, Step } from "../src/core/graph.js";
import { freshId, outputsOf as canvasOutputs, type Pipeline } from "../src/renderer/pages/pipeline/types.js";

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

  it("numbers a fresh id past the ones taken by steps and triggers", () => {
    const p = { id: "p", name: "p", running: false, retries: [], edges: [], triggers: [{ id: "build", kind: "connector" }], steps: [{ id: "build-2", name: "b", kind: "build" }] } as unknown as Pipeline;
    expect(freshId(p, "build")).toBe("build-3");
    expect(freshId(p, "ask-me")).toBe("ask-me");
  });
});
