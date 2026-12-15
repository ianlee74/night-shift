import { describe, expect, it } from "vitest";
import { PipelineConfig } from "../src/core/graph.js";
import { applyMoves, boxesIn, frameIds, moveBy, selIds, toggle, withoutBoxes } from "../src/renderer/pages/pipeline/selection.js";
import { boxHeight, W } from "../src/renderer/pages/pipeline/geometry.js";
import type { Pipeline } from "../src/renderer/pages/pipeline/types.js";

/** Selecting several boxes on the canvas, moving them together, and deleting them (#255). */

const kindOf = (id: string) => (id === "in" ? "trigger" : id === "sub" ? "sub" : "step");

const p = () =>
  PipelineConfig.parse({
    id: "p",
    name: "P",
    triggers: [{ id: "in", kind: "connector", connector: "slack", x: 0, y: 7 }],
    steps: [
      { id: "a", name: "A", kind: "wait", x: 240, y: 13 },
      { id: "b", name: "B", kind: "wait", x: 480, y: 27 },
      { id: "sorry", name: "Sorry", kind: "wait", x: 240, y: 303 },
      { id: "after", name: "After", kind: "wait", x: 480, y: 303 },
    ],
    subpipelines: [{ id: "sub", name: "On error", x: 0, y: 303 }],
    edges: [
      { from: "in", to: "a" },
      { from: "a", to: "b" },
      { from: "a", output: "error", to: "sub" },
      { from: "sub", to: "sorry" },
      { from: "sorry", to: "after" },
      { from: "b", output: "error", to: "sub" },
    ],
  }) as unknown as Pipeline;

describe("selection", () => {
  it("selIds: a line covers none, one box covers itself", () => {
    expect(selIds(null)).toEqual([]);
    expect(selIds({ kind: "edge", edge: { from: "a", to: "b" } })).toEqual([]);
    expect(selIds({ kind: "step", id: "a" })).toEqual(["a"]);
    expect(selIds({ kind: "boxes", ids: ["a", "b"] })).toEqual(["a", "b"]);
  });

  it("toggle adds and removes, and collapses to one box or none", () => {
    const one = toggle(null, ["a"], kindOf);
    expect(one).toEqual({ kind: "step", id: "a" });
    const two = toggle(one, ["in"], kindOf);
    expect(two).toEqual({ kind: "boxes", ids: ["a", "in"] });
    expect(toggle(two, ["b"], kindOf)).toEqual({ kind: "boxes", ids: ["a", "in", "b"] });
    expect(toggle(two, ["a"], kindOf)).toEqual({ kind: "trigger", id: "in" });
    expect(toggle(toggle(two, ["a"], kindOf), ["in"], kindOf)).toBeNull();
    expect(toggle({ kind: "step", id: "a" }, ["sub"], kindOf)).toEqual({ kind: "boxes", ids: ["a", "sub"] });
    // Several at once: taken out only when all are in already.
    expect(toggle(two, ["a", "in"], kindOf)).toBeNull();
    expect(toggle(two, ["a", "b"], kindOf)).toEqual({ kind: "boxes", ids: ["a", "in", "b"] });
    // A line is no box: selecting a box starts afresh.
    expect(toggle({ kind: "edge", edge: { from: "a", to: "b" } }, ["a"], kindOf)).toEqual({ kind: "step", id: "a" });
  });

  it("boxesIn counts a box the rectangle only touches, and leaves out one beside it", () => {
    const boxes = [
      { id: "a", x: 0, y: 0, outs: [""] },
      { id: "b", x: 400, y: 0, outs: [""] },
    ];
    expect(boxesIn(boxes, { x: W, y: 0, w: 10, h: 10 })).toEqual(["a"]);
    expect(boxesIn(boxes, { x: W + 1, y: 0, w: 10, h: 10 })).toEqual([]);
    expect(boxesIn(boxes, { x: 100, y: boxHeight(boxes[0]!) - 5, w: 400, h: 50 })).toEqual(["a", "b"]);
    expect(boxesIn(boxes, { x: 100, y: boxHeight(boxes[0]!) + 1, w: 400, h: 50 })).toEqual([]);
  });

  it("frameIds is the marker and its steps, not a step the main flow reaches", () => {
    expect(frameIds(p(), "sub")).toEqual(["sub", "sorry", "after"]);
    const back = { ...p(), edges: [...p().edges, { from: "sub", to: "b" }] };
    expect(frameIds(back, "sub")).toEqual(["sub", "sorry", "after"]);
  });

  it("moveBy keeps every offset exactly and snaps the grabbed box to the grid", () => {
    const boxes = [
      { id: "in", x: 0, y: 7 },
      { id: "a", x: 240, y: 13 },
      { id: "b", x: 480, y: 27 },
    ];
    const moves = moveBy(boxes, ["in", "a", "b"], "a", { x: 333, y: 98 });
    expect(moves.a).toEqual({ x: 330, y: 100 });
    for (const x of boxes) for (const y of boxes) expect(moves[y.id]!.x - moves[x.id]!.x).toBe(y.x - x.x), expect(moves[y.id]!.y - moves[x.id]!.y).toBe(y.y - x.y);
    // A box in the list twice moves once; an unknown grabbed box moves nothing.
    expect(Object.keys(moveBy(boxes, ["a", "a"], "a", { x: 0, y: 0 }))).toEqual(["a"]);
    expect(moveBy(boxes, ["a"], "nope", { x: 0, y: 0 })).toEqual({});
  });

  it("applyMoves moves steps, triggers and markers and changes nothing else", () => {
    const q = applyMoves(p(), { in: { x: 1, y: 2 }, b: { x: 3, y: 4 }, sub: { x: 5, y: 6 } });
    expect(q.triggers[0]).toMatchObject({ x: 1, y: 2 });
    expect(q.steps.find((s) => s.id === "b")).toMatchObject({ x: 3, y: 4 });
    expect(q.subpipelines![0]).toMatchObject({ x: 5, y: 6 });
    const back = applyMoves(q, { in: { x: 0, y: 7 }, b: { x: 480, y: 27 }, sub: { x: 0, y: 303 } });
    expect(back).toEqual(p());
    expect(p().steps.find((s) => s.id === "b")).toMatchObject({ x: 480, y: 27 });
  });

  it("withoutBoxes removes a marker with its start step, leaving no line to either", () => {
    const q = withoutBoxes(p(), ["sub", "sorry"]);
    expect(q.subpipelines).toEqual([]);
    expect(q.steps.map((s) => s.id)).toEqual(["a", "b", "after"]);
    expect(q.edges.filter((e) => ["sub", "sorry"].includes(e.from) || ["sub", "sorry"].includes(e.to))).toEqual([]);
  });

  it("withoutBoxes of a marker alone draws its lines again, and of a trigger drops its lines", () => {
    const q = withoutBoxes(p(), ["sub"]);
    expect(q.edges).toContainEqual({ from: "a", output: "error", to: "sorry" });
    expect(q.edges).toContainEqual({ from: "b", output: "error", to: "sorry" });
    expect(q.edges.some((e) => e.from === "sub" || e.to === "sub")).toBe(false);
    const r = withoutBoxes(p(), ["in", "b"]);
    expect(r.triggers).toEqual([]);
    expect(r.edges.some((e) => ["in", "b"].includes(e.from) || ["in", "b"].includes(e.to))).toBe(false);
  });
});
