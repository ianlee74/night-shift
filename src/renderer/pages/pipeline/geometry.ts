import { ERROR, NEEDS_YOU, type Edge } from "./types.js";

/**
 * The canvas's geometry, shared by the canvas, Auto-arrange and their tests: box sizes, where a
 * box's ports and entry are, and the path each line takes. A line is one curve from an output's
 * dot to the next box's header when that curve misses every other box; otherwise (a line that
 * skips columns past boxes in its way, or one that loops back to the left) it runs along a free
 * lane between the boxes, and no two lanes share the same stretch.
 */

export const W = 200;
export const HEAD = 30;
/** Snaps a position to the 10px grid. */
export const snap = (n: number) => Math.round(n / 10) * 10;
export const ROW = 20;
/** How far a lane keeps from a box, and from another lane. */
const MARGIN = 12;
const LANE = 10;
/** How far right of its port (or left of its target) a routed line turns. */
const TURN = 40;

export interface Placed {
  id: string;
  trigger: boolean;
  x: number;
  y: number;
  outs: string[];
}

export type Pt = [number, number];
/** A route: cubic curves end to end, each as its four points. */
export interface Route {
  edge: Edge;
  curves: Pt[][];
  d: string;
  /** Where a count on the line is drawn. */
  label: Pt;
}

export const heightOf = (outs: number) => HEAD + Math.max(1, outs) * ROW + 6;
export const boxHeight = (b: { outs: string[] }) => heightOf(b.outs.length);
export const portY = (b: { y: number }, i: number) => b.y + HEAD + i * ROW + ROW / 2;
/** A line comes in level with a box's first output, so a chain of boxes sits in one straight row. */
export const entryY = (b: { y: number }) => b.y + HEAD + ROW / 2;

/** How far a sub-pipeline's frame stands out from the boxes in it (the top has more room, for its title). */
export const FRAME_PAD = 16;
const FRAME_TOP = 34;

/** The rectangle of a sub-pipeline's frame round its boxes. */
export function frameOf(members: { x: number; y: number; outs: string[] }[]): { x: number; y: number; w: number; h: number } {
  const x0 = Math.min(...members.map((b) => b.x)) - FRAME_PAD;
  const y0 = Math.min(...members.map((b) => b.y)) - FRAME_TOP;
  const x1 = Math.max(...members.map((b) => b.x + W)) + FRAME_PAD;
  const y1 = Math.max(...members.map((b) => b.y + boxHeight(b))) + FRAME_PAD;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** An estimate of how far a port's tags reach right of its box (layout can't measure text). */
export function tagsWidth(names: string[]): number {
  if (!names.length) return 0;
  return 8 + names.reduce((n, s) => n + 18 + Math.ceil(6.5 * s.length), 0) + 4 * (names.length - 1);
}

/** Which of a box's ports a line leaves from: its output, or (with none named) its first own output. */
export function portIndex(a: Placed, e: Edge): number {
  if (a.trigger) return 0;
  return Math.max(0, a.outs.indexOf(e.output ?? a.outs.find((o) => o !== ERROR && o !== NEEDS_YOU) ?? ""));
}

export function pointAt(c: Pt[], t: number): Pt {
  const u = 1 - t;
  const k = [u * u * u, 3 * u * u * t, 3 * u * t * t, t * t * t];
  return [k.reduce((s, w, i) => s + w * c[i]![0], 0), k.reduce((s, w, i) => s + w * c[i]![1], 0)];
}

/** Points along a route, for hit-testing. */
export function samples(curves: Pt[][], n = 32): Pt[] {
  return curves.flatMap((c) => Array.from({ length: n + 1 }, (_, i) => pointAt(c, i / n)));
}

/** True when the point is inside the box (its border doesn't count). */
export function inside(b: Placed, [x, y]: Pt, inset = 1): boolean {
  return x > b.x + inset && x < b.x + W - inset && y > b.y + inset && y < b.y + boxHeight(b) - inset;
}

const straight = (a: Pt, b: Pt): Pt[] => [a, [a[0] + (b[0] - a[0]) / 3, a[1] + (b[1] - a[1]) / 3], [a[0] + (2 * (b[0] - a[0])) / 3, a[1] + (2 * (b[1] - a[1])) / 3], b];
/** From a to b, leaving and arriving level. */
const ess = (a: Pt, b: Pt): Pt[] => [a, [(a[0] + b[0]) / 2, a[1]], [(a[0] + b[0]) / 2, b[1]], b];
const path = (curves: Pt[][]) => `M ${curves[0]![0]![0]} ${curves[0]![0]![1]} ` + curves.map((c) => `C ${c[1]![0]} ${c[1]![1]}, ${c[2]![0]} ${c[2]![1]}, ${c[3]![0]} ${c[3]![1]}`).join(" ");

/** Whether two routes cross (sampled coarsely: it picks between lanes, it doesn't have to be exact). */
function crosses(a: Pt[], b: Pt[]): boolean {
  const d = (p: Pt, q: Pt, r: Pt) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  for (let i = 0; i + 1 < a.length; i++)
    for (let j = 0; j + 1 < b.length; j++) {
      const [p, q, r, t] = [a[i]!, a[i + 1]!, b[j]!, b[j + 1]!];
      if (Math.max(p[0], q[0]) < Math.min(r[0], t[0]) || Math.max(r[0], t[0]) < Math.min(p[0], q[0])) continue;
      if (d(p, q, r) * d(p, q, t) < 0 && d(r, t, p) * d(r, t, q) < 0) return true;
    }
  return false;
}

/**
 * The paths of every line, in edge order (an edge to or from a box that isn't there has none).
 * Lines that one curve can draw go first; then each of the others takes the nearest free lane
 * above or below that crosses the fewest lines already drawn.
 */
export function routeEdges(boxes: Placed[], edges: Edge[]): Route[] {
  const byId = new Map(boxes.map((b) => [b.id, b]));
  const lanes: { lo: number; hi: number; y: number }[] = [];
  const drawn: { e: Edge; pts: Pt[] }[] = [];
  // Lines into the same box, or out of the same output, meet by design.
  const meets = (e: Edge, o: Edge) => e.to === o.to || (e.from === o.from && portIndex(byId.get(e.from)!, e) === portIndex(byId.get(o.from)!, o));
  const routes = new Map<Edge, Route>();
  const later: { e: Edge; x1: number; y1: number; x2: number; y2: number }[] = [];
  for (const e of edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const x1 = a.x + W;
    const y1 = portY(a, portIndex(a, e));
    const x2 = b.x;
    const y2 = entryY(b);
    if (x2 >= x1 + TURN) {
      const c = Math.max(TURN, (x2 - x1) / 2);
      const direct: Pt[] = [[x1, y1], [x1 + c, y1], [x2 - c, y2], [x2, y2]];
      if (!samples([direct]).some((p) => boxes.some((o) => inside(o, p)))) {
        routes.set(e, { edge: e, curves: [direct], d: path([direct]), label: pointAt(direct, 0.5) });
        drawn.push({ e, pts: samples([direct], 12) });
        continue;
      }
    }
    later.push({ e, x1, y1, x2, y2 });
  }
  for (const { e, x1, y1, x2, y2 } of later) {
    const fwd = x2 >= x1 + TURN;
    // Forward: along a lane between the columns. Back to the left (a loop), or to a box above or
    // below: out right, along a lane past both boxes, in from the left.
    const lo = fwd ? x1 + TURN : Math.min(x1, x2) - TURN;
    const hi = fwd ? x2 - TURN : Math.max(x1, x2) + TURN;
    const shape = (ly: number): Pt[][] =>
      fwd
        ? [ess([x1, y1], [x1 + TURN, ly]), straight([x1 + TURN, ly], [x2 - TURN, ly]), ess([x2 - TURN, ly], [x2, y2])]
        : [[[x1, y1], [x1 + TURN, y1], [x1 + TURN, ly], [x1, ly]], straight([x1, ly], [x2, ly]), [[x2, ly], [x2 - TURN, ly], [x2 - TURN, y2], [x2, y2]]];
    const blocked: [number, number][] = [
      ...boxes.filter((b) => b.x < hi && b.x + W > lo).map((b): [number, number] => [b.y - MARGIN, b.y + boxHeight(b) + MARGIN]),
      ...lanes.filter((l) => l.lo < hi && l.hi > lo).map((l): [number, number] => [l.y - LANE, l.y + LANE]),
    ];
    const free = (y: number) => blocked.every(([p, q]) => y <= p || y >= q);
    const dist = (y: number) => Math.abs(y - y1) + Math.abs(y - y2);
    const ys = [y1, y2, (y1 + y2) / 2, ...blocked.flat()].filter(free).sort((p, q) => dist(p) - dist(q) || p - q);
    const mid = (y1 + y2) / 2;
    // The nearest two on each side (a line skipping columns may also run straight through between).
    const tries = [...ys.filter((y) => y < mid).slice(0, 2), ...ys.filter((y) => y >= mid).slice(0, 2)];
    let best = { y: ys[0]!, score: Infinity, pts: [] as Pt[] };
    for (const y of tries) {
      const pts = samples(shape(y), 12);
      const score = drawn.filter((o) => !meets(e, o.e) && crosses(pts, o.pts)).length * 400 + dist(y);
      if (score < best.score) best = { y, score, pts };
    }
    lanes.push({ lo, hi, y: best.y });
    drawn.push({ e, pts: best.pts });
    const curves = shape(best.y);
    routes.set(e, { edge: e, curves, d: path(curves), label: [(x1 + x2) / 2, best.y] });
  }
  return edges.flatMap((e) => routes.get(e) ?? []);
}
