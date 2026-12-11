import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { filledSamples } from "./helpers/sample-answers.js";
import { boxHeight, entryY, inside, portIndex, portY, routeEdges, samples, W, type Placed, type Pt, type Route } from "../src/renderer/pages/pipeline/geometry.js";
import { autoArrange } from "../src/renderer/pages/pipeline/layout.js";
import { outputsOf, type Pipeline } from "../src/renderer/pages/pipeline/types.js";

/** Auto-arrange's promise: no box on another, no line through a box, no two lines on one lane, and even branches. */

const arranged = (p: Pipeline) => {
  const pos = autoArrange(p);
  const boxes: Placed[] = [
    ...p.triggers.map((t) => ({ id: t.id, trigger: true, ...pos[t.id]!, outs: [""] })),
    ...p.steps.map((s) => ({ id: s.id, trigger: false, ...pos[s.id]!, outs: outputsOf(s) })),
  ];
  return { pos, boxes, routes: routeEdges(boxes, p.edges) };
};

/** Places where two lines cross or touch, leaving out lines into the same box or out of the same output (they meet by design). */
export function crossings(boxes: Placed[], routes: Route[]): number {
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const port = (r: Route) => `${r.edge.from}#${portIndex(byId.get(r.edge.from)!, r.edge)}`;
  const polys = routes.map((r) => samples(r.curves, 48));
  const cross = (p: Pt, q: Pt, r: Pt, s: Pt) => {
    const d = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    return d(p, q, r) * d(p, q, s) < 0 && d(r, s, p) * d(r, s, q) < 0;
  };
  let n = 0;
  for (let i = 0; i < routes.length; i++)
    for (let j = i + 1; j < routes.length; j++) {
      if (routes[i]!.edge.to === routes[j]!.edge.to || port(routes[i]!) === port(routes[j]!)) continue;
      const a = polys[i]!;
      const b = polys[j]!;
      let hit = false;
      for (let k = 0; k + 1 < a.length && !hit; k++) for (let m = 0; m + 1 < b.length && !hit; m++) hit = cross(a[k]!, a[k + 1]!, b[m]!, b[m + 1]!);
      if (hit) n++;
    }
  return n;
}

const overlap = (a: Placed, b: Placed) => a.x < b.x + W && b.x < a.x + W && a.y < b.y + boxHeight(b) && b.y < a.y + boxHeight(a);

function checkClean(p: Pipeline) {
  const { boxes, routes } = arranged(p);
  for (const b of boxes) expect(Number.isFinite(b.x) && Number.isFinite(b.y), b.id).toBe(true);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!), `${boxes[i]!.id} on ${boxes[j]!.id}`).toBe(false);
  expect(routes).toHaveLength(p.edges.length);
  for (const r of routes) {
    const through = boxes.filter((b) => samples(r.curves).some((pt) => inside(b, pt)));
    expect(through.map((b) => b.id), `${r.edge.from}:${r.edge.output ?? ""}->${r.edge.to}`).toEqual([]);
  }
  // No two routed lanes run along the same stretch.
  const lanes = routes.filter((r) => r.curves.length === 3).map((r) => ({ y: r.curves[1]![0]![1], lo: Math.min(r.curves[1]![0]![0], r.curves[1]![3]![0]), hi: Math.max(r.curves[1]![0]![0], r.curves[1]![3]![0]) }));
  for (let i = 0; i < lanes.length; i++) for (let j = i + 1; j < lanes.length; j++) if (lanes[i]!.lo < lanes[j]!.hi && lanes[j]!.lo < lanes[i]!.hi) expect(Math.abs(lanes[i]!.y - lanes[j]!.y)).toBeGreaterThanOrEqual(10);
}

const pipe = (triggers: string[], steps: Partial<Pipeline["steps"][number]>[], edges: Pipeline["edges"]): Pipeline =>
  ({ id: "p", name: "p", running: false, retries: [], triggers: triggers.map((id) => ({ id, kind: "connector", connector: "c" })), steps: steps.map((s) => ({ name: s.id, ...s })), edges }) as Pipeline;

describe("auto-arrange", () => {
  for (const ex of filledSamples()) {
    it(`lays out ${ex.id} with no box on another and no line through a box`, () => {
      for (const p of ex.doc.pipelines as Pipeline[]) checkClean(p);
    });
  }

  it("fans a step's branches out evenly about its outputs and joins them in the middle", () => {
    const p = pipe(
      ["in"],
      [
        { id: "ask", kind: "ask", outputs: ["yes", "no"] },
        { id: "a", kind: "wait" },
        { id: "b", kind: "wait" },
        { id: "j", kind: "join" },
      ],
      [
        { from: "in", to: "ask" },
        { from: "ask", output: "yes", to: "a" },
        { from: "ask", output: "no", to: "b" },
        { from: "a", to: "j" },
        { from: "b", to: "j" },
      ],
    );
    checkClean(p);
    const { boxes, routes } = arranged(p);
    expect(crossings(boxes, routes)).toBe(0);
    const at = (id: string) => boxes.find((b) => b.id === id)!;
    // In columns, left to right.
    expect([at("in").x, at("ask").x, at("a").x, at("j").x]).toEqual([...[0, 1, 2, 3].map((k) => k * at("ask").x)]);
    expect(at("a").x).toBe(at("b").x);
    // The two branches sit evenly either side of the middle of the two outputs, and the join sits between them.
    const mid = (portY(at("ask"), 0) + portY(at("ask"), 1)) / 2;
    expect(Math.abs(entryY(at("a")) - mid - (mid - entryY(at("b"))))).toBeLessThanOrEqual(1);
    expect(entryY(at("a"))).toBeLessThan(entryY(at("b")));
    expect(Math.abs(entryY(at("j")) - (portY(at("a"), 0) + portY(at("b"), 0)) / 2)).toBeLessThanOrEqual(1);
    // A straight run: the trigger's line meets the Ask me head on.
    expect(Math.abs(portY(at("in"), 0) - entryY(at("ask")))).toBeLessThanOrEqual(1);
  });

  it("keeps a loop back and a line that skips columns clear of every box", () => {
    const p = pipe(
      ["in"],
      [
        { id: "work", kind: "build", mode: "text" },
        { id: "check", kind: "ask", outputs: ["ok", "changes"] },
        { id: "push", kind: "action" },
        { id: "tell", kind: "action" },
      ],
      [
        { from: "in", to: "work" },
        { from: "work", to: "check" },
        { from: "check", output: "changes", to: "work" },
        { from: "check", output: "ok", to: "push" },
        { from: "push", to: "tell" },
        { from: "work", output: "error", to: "tell" },
        { from: "in", to: "tell" },
      ],
    );
    checkClean(p);
    // One crossing can't be helped: the loop from check back to work's left side closes round work's
    // error output, so its line to tell must cross the loop (or, looping over the top, check's ok line).
    const { boxes, routes } = arranged(p);
    expect(crossings(boxes, routes)).toBeLessThanOrEqual(1);
  });

  it("sets a plain chain in one level row with straight lines", () => {
    const p = pipe(["in"], [{ id: "a", kind: "wait" }, { id: "b", kind: "wait" }, { id: "c", kind: "wait" }], [
      { from: "in", to: "a" },
      { from: "a", to: "b" },
      { from: "b", to: "c" },
    ]);
    const { boxes, routes } = arranged(p);
    expect(new Set(boxes.map((b) => b.y))).toEqual(new Set([0]));
    expect(routes.every((r) => r.curves.length === 1 && r.curves[0]![0]![1] === r.curves[0]![3]![1])).toBe(true);
  });

  it("crosses no more lines in the examples than their hand-placed layouts do", () => {
    for (const ex of filledSamples())
      for (const p of ex.doc.pipelines as Pipeline[]) {
        const hand: Placed[] = [
          ...p.triggers.map((t) => ({ id: t.id, trigger: true, x: t.x ?? 0, y: t.y ?? 0, outs: [""] })),
          ...p.steps.map((s) => ({ id: s.id, trigger: false, x: s.x ?? 0, y: s.y ?? 0, outs: outputsOf(s) })),
        ];
        const { boxes, routes } = arranged(p);
        const before = crossings(hand, routeEdges(hand, p.edges));
        const after = crossings(boxes, routes);
        console.log(`${p.id}: ${before} crossings by hand, ${after} arranged`);
        expect(after).toBeLessThanOrEqual(before);
      }
  });

  it("starts at the left edge with no trigger and a step nothing leads to", () => {
    const p = pipe([], [{ id: "a", kind: "wait" }, { id: "b", kind: "wait" }, { id: "lone", kind: "wait" }], [{ from: "a", to: "b" }]);
    checkClean(p);
    const pos = autoArrange(p);
    expect(Math.min(...Object.values(pos).map((x) => x.x))).toBe(0);
    expect(pos.b!.x).toBeGreaterThan(pos.a!.x);
  });

  it("gives the same layout each time and handles an empty pipeline", () => {
    const p = filledSamples()[0]!.doc.pipelines[0] as Pipeline;
    expect(autoArrange(p)).toEqual(autoArrange(structuredClone(p)));
    expect(autoArrange(pipe([], [], []))).toEqual({});
  });
});
