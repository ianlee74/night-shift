import { HEAD, heightOf, ROW, W } from "./geometry.js";
import { ERROR, NEEDS_YOU, outputsOf, subsOf, type Edge, type Pipeline } from "./types.js";

/**
 * Auto-arrange: lays a pipeline out in columns, left to right, the way its lines run.
 *
 * 1. Lines that loop back are set aside (the canvas routes them round the boxes); the rest make
 *    the columns: each box goes one column right of the furthest box that leads to it, then as far
 *    right as the boxes it leads to allow, so lines are short.
 * 2. A line that skips columns holds a slot in each column it passes, so it has a free lane.
 * 3. Each column is ordered to cross as few lines as it can (sweeps by the average place of the
 *    boxes each box joins, then swapping neighbours while that helps), with outputs counted in their
 *    order down the box.
 * 4. Heights: each box is moved toward the outputs that lead to it and the boxes it leads to, as
 *    far as the boxes above and below it allow, so lines run straight where they can and a step's
 *    branches fan out evenly about it.
 */

export const COL = W + 80;
const GAP = 30;
const SLOT_GAP = 16;

interface Unit {
  id: string;
  /** A slot held for a line that skips this column. */
  slot: boolean;
  outs: number;
  h: number;
  layer: number;
}
interface Seg {
  from: number;
  port: number;
  to: number;
}

const portOff = (u: Unit, port: number) => (u.slot ? ROW / 2 : HEAD + port * ROW + ROW / 2);
const entryOff = (u: Unit) => (u.slot ? ROW / 2 : HEAD + ROW / 2);

export function autoArrange(p: Pipeline): Record<string, { x: number; y: number }> {
  const units: Unit[] = [
    ...p.triggers.map((t) => ({ id: t.id, slot: false, outs: 1, h: heightOf(1), layer: 0 })),
    ...p.steps.map((s) => {
      const outs = outputsOf(s).length;
      return { id: s.id, slot: false, outs, h: heightOf(outs), layer: 1 };
    }),
    // A sub-pipeline starts its own flow, like a trigger; the lines to it are hidden, so they don't count.
    ...subsOf(p).map((x) => ({ id: x.id, slot: false, outs: 1, h: heightOf(1), layer: 0 })),
  ];
  const n = units.length;
  if (!n) return {};
  const index = new Map(units.map((u, i) => [u.id, i]));
  const isTrigger = (i: number) => i < p.triggers.length;
  const isSub = (i: number) => i >= p.triggers.length + p.steps.length;
  const port = (from: number, e: Edge) => {
    if (isTrigger(from) || isSub(from)) return 0;
    const outs = outputsOf(p.steps[from - p.triggers.length]!);
    return Math.max(0, outs.indexOf(e.output ?? outs.find((o) => o !== ERROR && o !== NEEDS_YOU) ?? ""));
  };
  const edges = p.edges
    .map((e) => ({ from: index.get(e.from), to: index.get(e.to), e }))
    .filter((x): x is { from: number; to: number; e: Edge } => x.from !== undefined && x.to !== undefined && !isTrigger(x.to) && !isSub(x.to))
    .map((x) => ({ from: x.from, to: x.to, port: port(x.from, x.e) }))
    .sort((a, b) => a.from - b.from || a.port - b.port);

  // 1. Set loops aside: a line to a box still being walked from is a back line.
  const out: number[][] = Array.from({ length: n }, () => []);
  edges.forEach((e, k) => out[e.from]!.push(k));
  const state = new Array<number>(n).fill(0);
  const back = new Set<number>();
  const walk = (i: number) => {
    state[i] = 1;
    for (const k of out[i]!) {
      const t = edges[k]!.to;
      if (state[t] === 1) back.add(k);
      else if (state[t] === 0) walk(t);
    }
    state[i] = 2;
  };
  for (let i = 0; i < n; i++) if (state[i] === 0) walk(i);
  const fwd = edges.filter((_, k) => !back.has(k));

  // Columns: longest path from the left, then each box pulled right up to the boxes it leads to.
  const ins: number[][] = Array.from({ length: n }, () => []);
  const outs: number[][] = Array.from({ length: n }, () => []);
  for (const e of fwd) (ins[e.to]!.push(e.from), outs[e.from]!.push(e.to));
  const deg = ins.map((x) => x.length);
  const order: number[] = [];
  const queue = units.map((_, i) => i).filter((i) => deg[i] === 0);
  while (queue.length) {
    const i = queue.shift()!;
    order.push(i);
    for (const t of outs[i]!) if (--deg[t]! === 0) queue.push(t);
  }
  const layer: number[] = units.map((_, i) => (isTrigger(i) || isSub(i) ? 0 : 1));
  for (const i of order) for (const t of outs[i]!) layer[t] = Math.max(layer[t]!, layer[i]! + 1);
  for (const i of [...order].reverse()) {
    if (!outs[i]!.length) continue;
    const to = Math.min(...outs[i]!.map((t) => layer[t]!)) - 1;
    if (to > layer[i]!) layer[i] = to;
  }
  units.forEach((u, i) => (u.layer = layer[i]!));

  // 2. Slots for lines that skip columns.
  const segs: Seg[] = [];
  for (const e of fwd) {
    let from = e.from;
    let pt = e.port;
    for (let l = layer[e.from]! + 1; l < layer[e.to]!; l++) {
      units.push({ id: `~${e.from}-${e.to}-${l}`, slot: true, outs: 1, h: ROW, layer: l });
      segs.push({ from, port: pt, to: units.length - 1 });
      from = units.length - 1;
      pt = 0;
    }
    segs.push({ from, port: pt, to: e.to });
  }
  const depth = Math.max(...units.map((u) => u.layer)) + 1;
  const segIn: Seg[][] = units.map(() => []);
  const segOut: Seg[][] = units.map(() => []);
  for (const s of segs) (segIn[s.to]!.push(s), segOut[s.from]!.push(s));

  // 3. Order each column.
  const rank = [...order];
  let cols: number[][] = Array.from({ length: depth }, () => []);
  // Walk from the triggers so each box starts near the boxes it comes from.
  const seen = new Set<number>();
  const place = (i: number) => {
    if (seen.has(i)) return;
    seen.add(i);
    cols[units[i]!.layer]!.push(i);
    for (const s of [...segOut[i]!].sort((a, b) => a.port - b.port)) place(s.to);
  };
  for (const i of rank) place(i);

  const posOf = (cs: number[][]) => {
    const pos = new Array<number>(units.length);
    cs.forEach((c) => c.forEach((u, k) => (pos[u] = k)));
    return pos;
  };
  const crossings = (cs: number[][]) => {
    const pos = posOf(cs);
    let total = 0;
    for (let l = 0; l + 1 < depth; l++) {
      const ls = cs[l]!.flatMap((u) => segOut[u]!).map((s) => [pos[s.from]! * 1000 + s.port, pos[s.to]!] as const);
      for (let a = 0; a < ls.length; a++) for (let b = a + 1; b < ls.length; b++) if ((ls[a]![0] - ls[b]![0]) * (ls[a]![1] - ls[b]![1]) < 0) total++;
    }
    return total;
  };
  const frac = (s: Seg) => s.port / (units[s.from]!.outs + 1);
  let best = cols.map((c) => [...c]);
  let bestX = crossings(best);
  for (let it = 0; it < 12 && bestX > 0; it++) {
    const down = it % 2 === 0;
    const pos = posOf(cols);
    const ls = down ? [...Array(depth).keys()].slice(1) : [...Array(depth).keys()].reverse().slice(1);
    for (const l of ls) {
      const key = new Map<number, number>();
      for (const u of cols[l]!) {
        const ks = down ? segIn[u]!.map((s) => pos[s.from]! + frac(s)) : segOut[u]!.map((s) => pos[s.to]! - frac(s));
        key.set(u, ks.length ? ks.reduce((a, b) => a + b, 0) / ks.length : pos[u]!);
      }
      cols[l] = [...cols[l]!].sort((a, b) => key.get(a)! - key.get(b)!);
      cols[l]!.forEach((u, k) => (pos[u] = k));
    }
    const x = crossings(cols);
    if (x < bestX) (best = cols.map((c) => [...c])), (bestX = x);
  }
  cols = best;
  for (let better = true; better && bestX > 0; ) {
    better = false;
    for (const c of cols)
      for (let k = 0; k + 1 < c.length; k++) {
        [c[k], c[k + 1]] = [c[k + 1]!, c[k]!];
        const x = crossings(cols);
        if (x < bestX) (bestX = x), (better = true);
        else [c[k], c[k + 1]] = [c[k + 1]!, c[k]!];
      }
  }

  // 4. Heights.
  const top = new Array<number>(units.length).fill(0);
  const gap = (a: number, b: number) => (units[a]!.slot || units[b]!.slot ? SLOT_GAP : GAP);
  const settle = (c: number[], want: (u: number) => number | undefined) => {
    // Nearest tops to what each box wants that keep the column's order and gaps (pool adjacent violators).
    const off: number[] = [];
    c.forEach((u, k) => off.push(k ? off[k - 1]! + units[c[k - 1]!]!.h + gap(c[k - 1]!, u) : 0));
    const blocks: { sum: number; count: number; end: number }[] = [];
    c.forEach((u, k) => {
      blocks.push({ sum: (want(u) ?? top[u]!) - off[k]!, count: 1, end: k });
      while (blocks.length > 1 && blocks[blocks.length - 2]!.sum / blocks[blocks.length - 2]!.count > blocks[blocks.length - 1]!.sum / blocks[blocks.length - 1]!.count) {
        const b = blocks.pop()!;
        const a = blocks[blocks.length - 1]!;
        (a.sum += b.sum), (a.count += b.count), (a.end = b.end);
      }
    });
    let k = 0;
    for (const b of blocks) for (; k <= b.end; k++) top[c[k]!] = b.sum / b.count + off[k]!;
  };
  for (const c of cols) {
    // Start each column stacked about the same middle.
    let y = -c.reduce((s, u, k) => s + units[u]!.h + (k ? gap(c[k - 1]!, u) : 0), 0) / 2;
    c.forEach((u, k) => ((y += k ? gap(c[k - 1]!, u) : 0), (top[u] = y), (y += units[u]!.h)));
  }
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : undefined);
  const fromLeft = (u: number) => segIn[u]!.map((s) => top[s.from]! + portOff(units[s.from]!, s.port) - entryOff(units[u]!));
  const fromRight = (u: number) => segOut[u]!.map((s) => top[s.to]! + entryOff(units[s.to]!) - portOff(units[u]!, s.port));
  for (let it = 0; it < 8; it++) {
    if (it % 2 === 0) for (let l = 1; l < depth; l++) settle(cols[l]!, (u) => mean(fromLeft(u)));
    else for (let l = depth - 2; l >= 0; l--) settle(cols[l]!, (u) => mean(fromRight(u)));
  }
  for (let it = 0; it < 6; it++) {
    const ls = it % 2 === 0 ? [...Array(depth).keys()] : [...Array(depth).keys()].reverse();
    for (const l of ls) settle(cols[l]!, (u) => mean([...fromLeft(u), ...fromRight(u)]));
  }

  const minY = Math.min(...units.map((_, i) => top[i]!));
  const minL = Math.min(...units.map((u) => u.layer));
  const res: Record<string, { x: number; y: number }> = {};
  for (let i = 0; i < n; i++) res[units[i]!.id] = { x: (units[i]!.layer - minL) * COL, y: Math.round(top[i]! - minY) };
  return res;
}
