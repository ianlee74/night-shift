import { describe, expect, it } from "vitest";
import { readSketch, SKETCH_LANG } from "../src/renderer/assistant/sketch.js";
import { graphOf } from "../src/host/designer.js";

describe("pipeline sketches", () => {
  it("reads a plausible sketch and refuses one that doesn't read", () => {
    expect(SKETCH_LANG).toBe("night-shift-pipeline");
    expect(readSketch("name: T\ntriggers:\n  - id: in\nsteps:\n  - id: a\nedges:\n  - { from: in, to: a }")).toMatchObject({ name: "T", steps: [{ id: "a" }] });
    expect(readSketch('{"steps":[{"id":"a"}]}')).toMatchObject({ steps: [{ id: "a" }] });
    expect(readSketch("steps: [1, 2")).toBeNull();
    expect(readSketch("steps: nope")).toBeNull();
    expect(readSketch("steps:\n  - id: a\nedges: [{ from: a }]")).toBeNull();
  });
});

describe("graphOf", () => {
  it("keeps only what the diagram reads", () => {
    const g = graphOf({
      triggers: [{ id: "in", connector: "github", query: { secret: 1 }, x: 1 }],
      steps: [{ id: "a", kind: "build", prompt: "SECRET PROMPT", writes: { k: "v" }, outputs: ["x"] }, { nope: true }],
      edges: [{ from: "in", to: "a" }, { from: 1 }],
    });
    expect(g).toEqual({ triggers: [{ id: "in", connector: "github", x: 1 }], steps: [{ id: "a", kind: "build", outputs: ["x"] }], edges: [{ from: "in", to: "a" }] });
    expect(graphOf(null)).toBeUndefined();
  });
});
