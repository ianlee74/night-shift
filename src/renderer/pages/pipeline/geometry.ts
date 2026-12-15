import { ERROR, NEEDS_YOU, type Edge } from "./types.js";

/**
 * The canvas's geometry, shared by the canvas, Auto-arrange and their tests: box sizes, where a
 * box's ports and entry are, and the path each line takes. A line is one curve from an output's
 * dot to the next box's header. Each line picks, from a few curves (the middle bend, an early one,
 * a late one) and the free lanes between the boxes, the shape that crosses the fewest other lines,
 * preferring a plain curve; no two lanes share the same stretch.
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

/**
 * The kind icon in a box's lower-left corner: its size, its distance from the left and bottom
 * edges, and the least room kept between it and the header. A box is never shorter than that.
 */
export const ICON = 28;
export const ICON_PAD = 8;
const ICON_GAP = 7;
const MIN_H = HEAD + ICON_GAP + ICON + ICON_PAD;
export const heightOf = (outs: number) => Math.max(MIN_H, HEAD + Math.max(1, outs) * ROW + 6);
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

type Box4 = [number, number, number, number];
const boundsOf = (pts: Pt[]): Box4 => [Math.min(...pts.map((p) => p[0])), Math.min(...pts.map((p) => p[1])), Math.max(...pts.map((p) => p[0])), Math.max(...pts.map((p) => p[1]))];
const apart = (a: Box4, b: Box4) => a[2] < b[0] || b[2] < a[0] || a[3] < b[1] || b[3] < a[1];

/** One shape a line could take. */
interface Cand {
  curves: Pt[][];
  pts: Pt[];
  bounds: Box4;
  /** What the shape costs on top of its crossings. */
  cost: number;
  /** A lane's height (a curve has none). */
  y?: number;
}

interface Line {
  e: Edge;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** The curves that miss every box, in the order tried. */
  curveCands: Cand[];
  pick?: Cand;
}

/**
 * The paths of every line, in edge order (an edge to or from a box that isn't there has none).
 * Every line picks from a few curves (the middle bend, one that bends early, one that bends late)
 * and the free lanes round the boxes in its way (up to three each side). A candidate scores 400 per
 * other line it crosses plus its shape (a curve 0 or 40, a lane its extra rise and fall plus 80);
 * the lowest wins, ties to the one listed first. Lines are placed in a fixed geometric order, not
 * edge order, then each re-picks once against all the others, so the same boxes always give the
 * same routes.
 */
export function routeEdges(boxes: Placed[], edges: Edge[]): Route[] {
  const byId = new Map(boxes.map((b) => [b.id, b]));
  // Lines into the same box, or out of the same output, meet by design.
  const meets = (e: Edge, o: Edge) => e.to === o.to || (e.from === o.from && portIndex(byId.get(e.from)!, e) === portIndex(byId.get(o.from)!, o));
  const lines: Line[] = [];
  for (const e of edges) {
    const a = byId.get(e.from);
    const b = byId.get(e.to);
    if (!a || !b) continue;
    const x1 = a.x + W;
    const y1 = portY(a, portIndex(a, e));
    const x2 = b.x;
    const y2 = entryY(b);
    const curveCands: Cand[] = [];
    if (x2 >= x1 + TURN) {
      const c = Math.max(TURN, (x2 - x1) / 2);
      const shapes: [Pt, Pt, number][] = [[[x1 + c, y1], [x2 - c, y2], 0]];
      if (x2 - x1 > 2 * TURN) shapes.push([[x1 + TURN, y1], [x1 + TURN, y2], 40], [[x2 - TURN, y1], [x2 - TURN, y2], 40]);
      for (const [p, q, cost] of shapes) {
        const curve: Pt[] = [[x1, y1], p, q, [x2, y2]];
        if (samples([curve]).some((s) => boxes.some((o) => inside(o, s)))) continue;
        const pts = samples([curve], 12);
        curveCands.push({ curves: [curve], pts, bounds: boundsOf(pts), cost });
      }
    }
    lines.push({ e, x1, y1, x2, y2, curveCands });
  }
  // A fixed order: left to right, top to bottom, then by name.
  const key = (l: Line) => [byId.get(l.e.from)!.x, l.y1, byId.get(l.e.to)!.x, l.y2];
  lines.sort((p, q) => {
    const kp = key(p);
    const kq = key(q);
    for (let i = 0; i < kp.length; i++) if (kp[i] !== kq[i]) return kp[i]! - kq[i]!;
    const cmp = (s: string, t: string) => (s < t ? -1 : s > t ? 1 : 0);
    return cmp(p.e.from, q.e.from) || cmp(p.e.output ?? "", q.e.output ?? "") || cmp(p.e.to, q.e.to);
  });

  const span = (l: Line) => (l.x2 >= l.x1 + TURN ? { lo: l.x1 + TURN, hi: l.x2 - TURN } : { lo: Math.min(l.x1, l.x2) - TURN, hi: Math.max(l.x1, l.x2) + TURN });
  const held = new Map<Line, { lo: number; hi: number; y: number }>();
  const score = (l: Line, c: Cand, others: Line[]) => {
    let n = 0;
    for (const o of others) if (o !== l && o.pick && !meets(l.e, o.e) && !apart(c.bounds, o.pick.bounds) && crosses(c.pts, o.pick.pts)) n++;
    return n * 400 + c.cost;
  };
  const candidates = (l: Line): Cand[] => {
    const { x1, y1, x2, y2 } = l;
    const fwd = x2 >= x1 + TURN;
    // Forward: along a lane between the columns. Back to the left (a loop), or to a box above or
    // below: out right, along a lane past both boxes, in from the left.
    const { lo, hi } = span(l);
    const shape = (ly: number): Pt[][] =>
      fwd
        ? [ess([x1, y1], [x1 + TURN, ly]), straight([x1 + TURN, ly], [x2 - TURN, ly]), ess([x2 - TURN, ly], [x2, y2])]
        : [[[x1, y1], [x1 + TURN, y1], [x1 + TURN, ly], [x1, ly]], straight([x1, ly], [x2, ly]), [[x2, ly], [x2 - TURN, ly], [x2 - TURN, y2], [x2, y2]]];
    const blocked: [number, number][] = [
      ...boxes.filter((b) => b.x < hi && b.x + W > lo).map((b): [number, number] => [b.y - MARGIN, b.y + boxHeight(b) + MARGIN]),
      ...[...held].filter(([o, h]) => o !== l && h.lo < hi && h.hi > lo).map(([, h]): [number, number] => [h.y - LANE, h.y + LANE]),
    ];
    const free = (y: number) => blocked.every(([p, q]) => y <= p || y >= q);
    const dist = (y: number) => Math.abs(y - y1) + Math.abs(y - y2);
    const ys = [...new Set([y1, y2, (y1 + y2) / 2, ...blocked.flat()])].filter(free).sort((p, q) => dist(p) - dist(q) || p - q);
    const mid = (y1 + y2) / 2;
    // The nearest three on each side (a line skipping columns may also run straight through between).
    const near = new Set([...ys.filter((y) => y < mid).slice(0, 3), ...ys.filter((y) => y >= mid).slice(0, 3)]);
    const heights = ys.filter((y) => near.has(y));
    if (!heights.length) heights.push(ys[0] ?? y1);
    const lanes = heights.map((y): Cand => {
      const curves = shape(y);
      const pts = samples(curves, 12);
      return { curves, pts, bounds: boundsOf(pts), cost: dist(y) + 80, y };
    });
    return [...l.curveCands, ...lanes];
  };
  const choose = (l: Line, others: Line[], current?: Cand) => {
    let best = current;
    let bestScore = current ? score(l, current, others) : Infinity;
    for (const c of candidates(l)) {
      const s = score(l, c, others);
      if (s < bestScore) [best, bestScore] = [c, s];
    }
    l.pick = best;
    if (best?.y !== undefined) held.set(l, { ...span(l), y: best.y });
  };
  // First each line against those placed before it, then once more against all the others.
  lines.forEach((l, i) => choose(l, lines.slice(0, i)));
  for (const l of lines) {
    const current = l.pick;
    held.delete(l);
    choose(l, lines, current);
  }

  const routes = new Map<Edge, Route>();
  for (const l of lines) {
    const c = l.pick!;
    routes.set(l.e, { edge: l.e, curves: c.curves, d: path(c.curves), label: c.y === undefined ? pointAt(c.curves[0]!, 0.5) : [(l.x1 + l.x2) / 2, c.y] });
  }
  return edges.flatMap((e) => routes.get(e) ?? []);
}
