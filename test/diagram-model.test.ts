import { describe, expect, it } from "vitest";
import { describeDiagram, diagramOf, diffMarks } from "../src/renderer/pages/pipeline/diagram-model.js";
import { autoArrange } from "../src/renderer/pages/pipeline/layout.js";
import { W } from "../src/renderer/pages/pipeline/geometry.js";

const cfg = (over: Record<string, unknown> = {}) => ({
  triggers: [{ id: "in", name: "New issue", connector: "github" }],
  steps: [
    { id: "triage", name: "Triage", kind: "decision", method: "ai", outputs: ["bug", "question"] },
    { id: "fix", name: "Fix it", kind: "build" },
  ],
  edges: [
    { from: "in", to: "triage" },
    { from: "triage", output: "bug", to: "fix" },
  ],
  ...over,
});

describe("diagramOf", () => {
  it("builds boxes, outputs and routes", () => {
    const m = diagramOf(cfg());
    expect(m.boxes.map((b) => b.id)).toEqual(["in", "triage", "fix"]);
    expect(m.boxes.find((b) => b.id === "triage")).toMatchObject({ outs: ["bug", "question"], cls: "d-ai", sub: "Decide · AI", glyph: "◆" });
    expect(m.boxes[0]).toMatchObject({ trigger: true, cls: "d-trigger", sub: "Trigger" });
    expect(m.routes).toHaveLength(2);
    expect(m.view.w).toBeGreaterThan(W);
  });

  it("arranges boxes that have no x/y like Auto-arrange, and keeps stored positions", () => {
    const p = cfg();
    const m = diagramOf(p);
    const want = autoArrange({ ...p, id: "x", name: "x", running: false, retries: [] } as any);
    for (const b of m.boxes) expect({ x: b.x, y: b.y }).toEqual(want[b.id]);
    const placed = cfg({ triggers: [{ id: "in", connector: "github", x: 5, y: 6 }], steps: p.steps.map((s, i) => ({ ...s, x: 300 + i, y: 40 })) });
    expect(diagramOf(placed).boxes.map((b) => [b.x, b.y])).toEqual([[5, 6], [300, 40], [301, 40]]);
  });

  it("uses the plain grid for missing positions when asked for stored ones", () => {
    expect(diagramOf(cfg(), { arrange: "stored" }).boxes.find((b) => b.id === "triage")).toMatchObject({ x: 240, y: 0 });
  });

  it("shows error and needs you only when a line uses them, and drops lines to unknown ids", () => {
    const quiet = diagramOf(cfg());
    expect(quiet.boxes.find((b) => b.id === "fix")!.outs).toEqual(["done"]);
    const wired = diagramOf(cfg({ edges: [{ from: "fix", output: "error", to: "triage" }, { from: "fix", to: "ghost" }] }));
    expect(wired.boxes.find((b) => b.id === "fix")!.outs).toContain("error");
    expect(wired.routes).toHaveLength(1);
  });

  it("describes the wiring", () => {
    expect(describeDiagram(diagramOf(cfg()))).toBe("New issue → Triage. Triage: bug → Fix it.");
    expect(describeDiagram(diagramOf(cfg({ edges: [{ from: "in", to: "nope" }] })))).toBe("");
  });
});

describe("diffMarks", () => {
  it("marks new and changed steps, and names the removed ones, ignoring x/y", () => {
    const before = cfg();
    const after = cfg({
      triggers: [{ id: "in", name: "New issue", connector: "github", x: 3, y: 4 }],
      steps: [
        { id: "triage", name: "Triage", kind: "decision", method: "ai", outputs: ["bug", "question"], x: 9, y: 9 },
        { id: "reply", name: "Reply", kind: "action", function: "reply-to-source" },
      ],
      edges: [
        { from: "in", to: "triage" },
        { from: "triage", output: "question", to: "reply" },
      ],
    });
    const d = diffMarks(before, after);
    expect(d.marks).toEqual({ reply: "new", triage: "changed" });
    expect(d.removed).toEqual(["Fix it"]);
  });

  it("marks a step whose settings change", () => {
    const after = cfg({ steps: [{ id: "triage", name: "Triage", kind: "decision", method: "rule", outputs: ["bug", "question"] }, cfg().steps[1]] });
    expect(diffMarks(cfg(), after).marks).toEqual({ triage: "changed" });
    expect(diffMarks(cfg(), cfg()).marks).toEqual({});
  });
});
