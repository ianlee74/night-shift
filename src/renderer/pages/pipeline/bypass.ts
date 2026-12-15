import { offOutputs, outOf, type Edge, type Pipeline } from "./types.js";
import type { Box } from "./boxes.js";

/**
 * The virtual lines the canvas draws round steps that are turned off and skip their items: from each
 * source of an off skip step to where items go instead. They are never saved and can't be selected.
 * Mirrors the engine's skipOrAsk: the one own output is followed (graph.ts `targets`).
 */
export function bypasses(p: Pipeline, all: Box[]): Edge[] {
  const byId = new Map(all.map((b) => [b.id, b]));
  const isOffSkip = (id: string) => {
    const b = byId.get(id);
    return !!b && b.disabled && !!b.skips && !b.marker && !b.trigger;
  };
  const targetsOf = (id: string): string[] => {
    const step = p.steps.find((s) => s.id === id);
    const out = step ? offOutputs(step)[0] : undefined;
    if (out === undefined) return [];
    return p.edges.filter((e) => e.from === id && outOf(p, e) === out).map((e) => e.to);
  };
  /** Where items end up after `id`: past any chain of off skip steps. */
  const ends = (id: string): string[] => {
    const seen = new Set<string>([id]);
    const found: string[] = [];
    const walk = (cur: string) => {
      for (const t of targetsOf(cur)) {
        if (isOffSkip(t)) {
          if (seen.has(t)) continue;
          seen.add(t);
          walk(t);
        } else found.push(t);
      }
    };
    walk(id);
    return found;
  };

  const result: Edge[] = [];
  const key = (e: Edge) => `${e.from}\u0000${outOf(p, e)}\u0000${e.to}`;
  const seenKeys = new Set<string>();
  for (const e of p.edges) {
    // A line from one off skip step to the next is passed over by the first step's own bypass.
    if (!isOffSkip(e.to) || isOffSkip(e.from)) continue;
    for (const t of ends(e.to)) {
      if (byId.get(t)?.marker) continue;
      if (t === e.from) continue;
      const v: Edge = { from: e.from, ...(e.output !== undefined ? { output: e.output } : {}), to: t };
      if (p.edges.some((r) => r.from === v.from && outOf(p, r) === outOf(p, v) && r.to === t)) continue;
      const k = key(v);
      if (seenKeys.has(k)) continue;
      seenKeys.add(k);
      result.push(v);
    }
  }
  return result;
}
