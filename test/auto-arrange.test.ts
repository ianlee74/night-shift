import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { filledSamples } from "./helpers/sample-answers.js";
import { readFileSync } from "node:fs";
import { boxHeight, entryY, frameOf, inside, portIndex, portY, ROW, routeEdges, samples, tagsWidth, W, HEAD, type Placed, type Pt, type Route } from "../src/renderer/pages/pipeline/geometry.js";
import { autoArrange, BAND_GAP } from "../src/renderer/pages/pipeline/layout.js";
import { frameIds } from "../src/renderer/pages/pipeline/selection.js";
import { outputsOf, subsOf, type Pipeline } from "../src/renderer/pages/pipeline/types.js";

/** Auto-arrange's promise: no box on another, no line through a box, no two lines on one lane, and even branches. */

const arranged = (p: Pipeline) => {
  const pos = autoArrange(p);
  const subIds = new Set(subsOf(p).map((x) => x.id));
  const boxes: Placed[] = [
    ...p.triggers.map((t) => ({ id: t.id, trigger: true, ...pos[t.id]!, outs: [""] })),
    ...p.steps.map((s) => ({ id: s.id, trigger: false, ...pos[s.id]!, outs: outputsOf(s) })),
    ...subsOf(p).map((x) => ({ id: x.id, trigger: true, ...pos[x.id]!, outs: [""] })),
  ];
  // Lines to a sub-pipeline aren't drawn (their outputs show tags).
  return { pos, boxes, routes: routeEdges(boxes, p.edges.filter((e) => !subIds.has(e.to))) };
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

const rectsTouch = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** `shared`: two sub-pipelines share a step, so their frames overlap and aren't checked. */
function checkClean(p: Pipeline, shared = false) {
  const { boxes, routes } = arranged(p);
  const subIds = new Set(subsOf(p).map((x) => x.id));
  for (const b of boxes) expect(Number.isFinite(b.x) && Number.isFinite(b.y), b.id).toBe(true);
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) expect(overlap(boxes[i]!, boxes[j]!), `${boxes[i]!.id} on ${boxes[j]!.id}`).toBe(false);
  if (!shared) {
    const frames = subsOf(p).map((x) => {
      const ids = frameIds(p, x.id);
      return { id: x.id, ids, rect: frameOf(boxes.filter((b) => ids.includes(b.id))) };
    });
    for (const f of frames)
      for (const b of boxes.filter((b) => !f.ids.includes(b.id))) expect(rectsTouch({ x: b.x, y: b.y, w: W, h: boxHeight(b) }, f.rect), `${b.id} inside the frame of ${f.id}`).toBe(false);
    for (let i = 0; i < frames.length; i++) for (let j = i + 1; j < frames.length; j++) expect(rectsTouch(frames[i]!.rect, frames[j]!.rect, BAND_GAP), `frames of ${frames[i]!.id} and ${frames[j]!.id} too close`).toBe(false);
  }
  // No port's tags reach over another box or a marker.
  const tagged = new Map<string, string[]>();
  for (const e of p.edges) {
    const a = boxes.find((b) => b.id === e.from);
    if (!subIds.has(e.to) || !a) continue;
    const k = `${e.from}:${portIndex(a, e)}`;
    tagged.set(k, [...(tagged.get(k) ?? []), subsOf(p).find((x) => x.id === e.to)!.name]);
  }
  for (const [k, names] of tagged) {
    const [id, port] = [k.slice(0, k.lastIndexOf(":")), Number(k.slice(k.lastIndexOf(":") + 1))];
    const a = boxes.find((b) => b.id === id)!;
    const tag = { x: a.x + W, y: a.y + HEAD + port * ROW, w: tagsWidth(names), h: ROW };
    for (const b of boxes.filter((b) => b.id !== id)) expect(rectsTouch(tag, { x: b.x, y: b.y, w: W, h: boxHeight(b) }), `tags of ${id} over ${b.id}`).toBe(false);
  }
  expect(routes).toHaveLength(p.edges.filter((e) => !subIds.has(e.to)).length);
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

  it("lays out pipelines without sub-pipelines exactly as before", () => {
    const before = JSON.parse(readFileSync(new URL("./fixtures/auto-arrange-before.json", import.meta.url), "utf8")) as Record<string, unknown>;
    let n = 0;
    for (const ex of filledSamples())
      for (const p of ex.doc.pipelines as Pipeline[]) {
        if (subsOf(p).length) continue;
        expect(autoArrange(p), `${ex.id}/${p.id}`).toEqual(before[`${ex.id}/${p.id}`]);
        n++;
      }
    expect(n).toBe(Object.keys(before).length);
  });

  describe("sub-pipelines", () => {
    const withSubs = (base: Pipeline, subs: { id: string; name: string }[], edges: Pipeline["edges"]): Pipeline => ({ ...base, subpipelines: subs, edges: [...base.edges, ...edges] });
    const chain = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `s${i + 1}`, kind: "wait" as const }));
    const main = (n: number) => pipe(["in"], chain(n), [{ from: "in", to: "s1" }, ...Array.from({ length: n - 1 }, (_, i) => ({ from: `s${i + 1}`, to: `s${i + 2}` }))]);
    const names = ["Sub-pipeline 12 retry later", "Sub-pipeline 13 retry later", "Sub-pipeline 14 retry later"];

    it("keeps three long-named sub-pipelines sent from several columns clear of tags, frames and each other", () => {
      const base = main(5);
      const p = withSubs(
        { ...base, steps: [...base.steps, { id: "h1", name: "h1", kind: "wait" }, { id: "h2", name: "h2", kind: "wait" }, { id: "h3", name: "h3", kind: "wait" }, { id: "h4", name: "h4", kind: "wait" }] } as Pipeline,
        names.map((name, i) => ({ id: `sub${i + 1}`, name })),
        [
          { from: "s1", output: "error", to: "sub1" },
          { from: "s1", output: "error", to: "sub2" },
          { from: "s2", output: "error", to: "sub2" },
          { from: "s4", output: "error", to: "sub3" },
          { from: "s5", output: "error", to: "sub1" },
          { from: "sub1", to: "h1" },
          { from: "h1", to: "h2" },
          { from: "sub2", to: "h3" },
          { from: "sub3", to: "h4" },
        ],
      );
      checkClean(p);
      const pos = autoArrange(p);
      const mainBottom = Math.max(...["in", "s1", "s2", "s3", "s4", "s5"].map((id) => pos[id]!.y + boxHeight({ outs: id === "in" ? [""] : outputsOf(p.steps.find((s) => s.id === id)!) })));
      expect(pos.sub1!.y).toBeGreaterThanOrEqual(mainBottom + BAND_GAP);
      expect(pos.sub2!.y).toBeGreaterThan(pos.sub1!.y);
      expect(pos.sub3!.y).toBeGreaterThan(pos.sub2!.y);
    });

    it("handles a sub-pipeline's step that leads back into the main flow", () => {
      const p = withSubs(main(3), [{ id: "sub1", name: names[0]! }], [
        { from: "s1", output: "error", to: "sub1" },
        { from: "sub1", to: "back" },
        { from: "back", to: "s2" },
      ]);
      p.steps.push({ id: "back", name: "back", kind: "wait" } as Pipeline["steps"][number]);
      checkClean(p);
    });

    it("gives a sub-pipeline with no steps a band of its own", () => {
      const p = withSubs(main(3), [{ id: "empty", name: names[0]! }, { id: "empty2", name: names[1]! }], [{ from: "s1", output: "error", to: "empty" }]);
      checkClean(p);
      expect(autoArrange(p).empty!.y).toBeGreaterThan(autoArrange(p).s1!.y);
    });

    it("puts a step two sub-pipelines share in the first one's band", () => {
      const p = withSubs(
        { ...main(2), steps: [...main(2).steps, { id: "x", name: "x", kind: "wait" }, { id: "y", name: "y", kind: "wait" }, { id: "both", name: "both", kind: "wait" }] } as Pipeline,
        [{ id: "a", name: names[0]! }, { id: "b", name: names[1]! }],
        [
          { from: "s1", output: "error", to: "a" },
          { from: "s2", output: "error", to: "b" },
          { from: "a", to: "x" },
          { from: "x", to: "both" },
          { from: "b", to: "y" },
          { from: "y", to: "both" },
        ],
      );
      checkClean(p, true);
      const pos = autoArrange(p);
      expect(pos.both!.y).toBeLessThan(pos.b!.y);
    });
  });

  it("gives the same layout each time and handles an empty pipeline", () => {
    const p = filledSamples()[0]!.doc.pipelines[0] as Pipeline;
    expect(autoArrange(p)).toEqual(autoArrange(structuredClone(p)));
    expect(autoArrange(pipe([], [], []))).toEqual({});
  });
});

describe("line routing", () => {
  const box = (id: string, x: number, y: number, outs = [""]): Placed => ({ id, trigger: false, x, y, outs });
  const clear = (boxes: Placed[], routes: Route[]) => {
    for (const r of routes) for (const p of samples(r.curves)) for (const b of boxes) expect(inside(b, p), `${r.edge.from}->${r.edge.to} in ${b.id}`).toBe(false);
  };
  const fan = () => {
    const boxes = [box("P", 0, 0, ["a", "b"]), box("T1", 300, 90), box("T2", 900, 50)];
    const edges = [{ from: "P", output: "a", to: "T1" }, { from: "P", output: "b", to: "T2" }];
    return { boxes, edges };
  };

  it("leaves a clean curve as it was", () => {
    const boxes = [box("A", 0, 0), box("B", 400, 0)];
    const [r] = routeEdges(boxes, [{ from: "A", to: "B" }]);
    expect(r!.curves).toEqual([[[200, 40], [300, 40], [300, 40], [400, 40]]]);
  });

  it("goes under a box rather than cross the line into it", () => {
    const { boxes, edges } = fan();
    const routes = routeEdges(boxes, edges);
    expect(crossings(boxes, routes)).toBe(0);
    clear(boxes, routes);
  });

  it("gives the same routes whatever the order of the edges", () => {
    const same = (boxes: Placed[], edges: { from: string; output?: string; to: string }[], what: string) => {
      const a = routeEdges(boxes, edges);
      const b = routeEdges(boxes, [...edges].reverse());
      for (const r of a) expect(b.find((x) => x.edge === r.edge)!.d, what).toBe(r.d);
    };
    const { boxes, edges } = fan();
    same(boxes, edges, "fan");
    for (const ex of filledSamples())
      for (const p of ex.doc.pipelines as Pipeline[]) {
        const hand: Placed[] = [
          ...p.triggers.map((t) => ({ id: t.id, trigger: true, x: t.x ?? 0, y: t.y ?? 0, outs: [""] })),
          ...p.steps.map((s) => ({ id: s.id, trigger: false, x: s.x ?? 0, y: s.y ?? 0, outs: outputsOf(s) })),
        ];
        same(hand, p.edges, `${ex.id}/${p.id}`);
      }
  });

  it("keeps a curve, bent later, where the middle curve would clip a box", () => {
    const boxes = [box("A", 0, 0), box("M", 400, 140), box("T", 700, 200)];
    const [r] = routeEdges(boxes, [{ from: "A", to: "T" }]);
    expect(r!.curves).toHaveLength(1);
    clear(boxes, [r!]);
  });

  it("leaves an unavoidable crossing as two curves", () => {
    const boxes = [box("P", 0, 0, ["a", "b"]), box("T1", 400, 100), box("T2", 400, 0)];
    const routes = routeEdges(boxes, [{ from: "P", output: "a", to: "T1" }, { from: "P", output: "b", to: "T2" }]);
    expect(crossings(boxes, routes)).toBe(1);
    expect(routes.every((r) => r.curves.length === 1)).toBe(true);
  });
});
