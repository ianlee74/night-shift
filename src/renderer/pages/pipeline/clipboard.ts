import { boxes } from "./boxes.js";
import { boxHeight, snap, W } from "./geometry.js";
import { frameIds } from "./selection.js";
import { freshId, STEP_KINDS, subColor, subsOf, type Edge, type Pipeline, type Step, type Subpipeline, type Trigger } from "./types.js";

/**
 * Copy and paste of canvas boxes: the pieces and the lines between them as tagged JSON text.
 * Pure (no React, no DOM), so it can be tested without drawing the canvas. The engine never sees
 * a fragment; it only sees the pipeline the paste produced, which Save checks like any edit.
 */

export interface Fragment {
  nightShift: "pipeline-fragment";
  version: 1;
  triggers: Trigger[];
  steps: Step[];
  subpipelines: Subpipeline[];
  edges: Edge[];
}

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_BOXES = 500;
const MARGIN = 20;

/** The selected ids widened to whole sub-pipelines, in canvas order, without duplicates or unknown ids. */
export function copyIds(p: Pipeline, ids: string[]): string[] {
  const want = new Set(ids);
  for (const x of subsOf(p)) if (want.has(x.id)) for (const m of frameIds(p, x.id)) want.add(m);
  return [...p.triggers.map((t) => t.id), ...p.steps.map((s) => s.id), ...subsOf(p).map((x) => x.id)].filter((id) => want.has(id));
}

/** The fragment for these ids (whole boxes, and the lines with both ends among them). */
export function fragmentOf(p: Pipeline, ids: string[]): Fragment {
  const have = new Set(ids);
  return {
    nightShift: "pipeline-fragment",
    version: 1,
    triggers: p.triggers.filter((t) => have.has(t.id)).map((t) => structuredClone(t)),
    steps: p.steps.filter((s) => have.has(s.id)).map((s) => structuredClone(s)),
    subpipelines: subsOf(p)
      .filter((x) => have.has(x.id))
      .map((x) => ({ ...structuredClone(x), color: subColor(p, x.id) })),
    edges: p.edges.filter((e) => have.has(e.from) && have.has(e.to)).map((e) => structuredClone(e)),
  };
}

export const fragmentText = (f: Fragment): string => JSON.stringify(f, null, 2);

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The fragment in clipboard text: null when it isn't one (ordinary text), "bad" when it is tagged but unusable. */
export function readFragment(text: string): Fragment | null | "bad" {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(v) || v.nightShift !== "pipeline-fragment") return null;
  if (v.version !== 1) return "bad";
  const { triggers, steps, subpipelines, edges } = v;
  if (!Array.isArray(triggers) || !Array.isArray(steps) || !Array.isArray(subpipelines) || !Array.isArray(edges)) return "bad";
  const all = [...triggers, ...steps, ...subpipelines];
  if (!all.length || all.length > MAX_BOXES) return "bad";
  const seen = new Set<string>();
  for (const b of all) {
    if (!isObj(b) || typeof b.id !== "string" || !ID.test(b.id) || seen.has(b.id)) return "bad";
    seen.add(b.id);
  }
  for (const s of steps as Record<string, unknown>[]) if (typeof s.name !== "string" || !STEP_KINDS.some((k) => k.kind === s.kind)) return "bad";
  for (const t of triggers as Record<string, unknown>[]) if (t.kind !== "connector" && t.kind !== "schedule" && t.kind !== "ai") return "bad";
  for (const x of subpipelines as Record<string, unknown>[]) if (typeof x.name !== "string") return "bad";
  for (const e of edges) if (!isObj(e) || typeof e.from !== "string" || typeof e.to !== "string") return "bad";
  return {
    nightShift: "pipeline-fragment",
    version: 1,
    triggers: triggers as Trigger[],
    steps: steps as Step[],
    subpipelines: subpipelines as Subpipeline[],
    edges: (edges as Edge[]).filter((e) => seen.has(e.from) && seen.has(e.to)),
  };
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Pastes a fragment into a pipeline: new ids where needed, lines and references rewritten, placed clear of the boxes there. */
export function pasteFragment(target: Pipeline, f: Fragment): { pipeline: Pipeline; ids: string[] } {
  const src = structuredClone(f);
  const order = [...src.triggers.map((t) => t.id), ...src.steps.map((s) => s.id), ...src.subpipelines.map((x) => x.id)];
  // New ids, in fragment order.
  const map = new Map<string, string>();
  const given: Pipeline = { ...target, triggers: [...target.triggers], steps: [...target.steps], subpipelines: [...subsOf(target)] };
  const taken = (id: string) => given.steps.some((s) => s.id === id) || given.triggers.some((t) => t.id === id) || subsOf(given).some((x) => x.id === id);
  for (const id of order) {
    const nid = taken(id) ? freshId(given, id.replace(/-\d+$/, "")) : id;
    map.set(id, nid);
    given.steps.push({ id: nid } as Step);
  }
  const re = (id: string) => map.get(id) ?? id;

  // Names: sub-pipelines must not repeat one the target has.
  const names = new Set(subsOf(target).map((x) => x.name.toLowerCase()));
  for (const x of src.subpipelines) {
    let name = x.name;
    for (let n = 2; names.has(name.toLowerCase()); n++) name = `${x.name} ${n}`;
    names.add(name.toLowerCase());
    x.name = name;
  }

  // Placement.
  const frag: Pipeline = { id: "", name: "", running: false, retries: [], triggers: src.triggers, steps: src.steps, subpipelines: src.subpipelines, edges: [] };
  const heights = new Map(boxes(frag).map((b) => [b.id, boxHeight(b)]));
  const spots = order.map((id) => {
    const b = [...src.triggers, ...src.steps, ...src.subpipelines].find((x) => x.id === id)!;
    return { id, x: b.x ?? 0, y: b.y ?? 0, h: heights.get(id) ?? 0 };
  });
  const there = boxes(target);
  const overlaps = spots.some((s) => there.some((b) => s.x - MARGIN <= b.x + W && b.x <= s.x + W + MARGIN && s.y - MARGIN <= b.y + boxHeight(b) && b.y <= s.y + s.h + MARGIN));
  let dx = 0;
  let dy = 0;
  if (overlaps) {
    const minX = Math.min(...spots.map((s) => s.x));
    const minY = Math.min(...spots.map((s) => s.y));
    const bottom = Math.max(...there.map((b) => b.y + boxHeight(b)));
    dx = snap(minX) - minX;
    dy = snap(bottom + 40) - minY;
  }
  const at = <T extends { x?: number; y?: number }>(b: T): T => ({ ...b, x: snap((b.x ?? 0) + dx), y: snap((b.y ?? 0) + dy) });

  const rewriteRules = (s: Step): Step => {
    let q = s;
    if (q.session && map.has(q.session)) q = { ...q, session: re(q.session) };
    if (q.rules)
      q = {
        ...q,
        rules: q.rules.map((r) => ({
          ...r,
          if: r.if.replace(/visits\(\s*(['"])([^'"]*)\1/g, (m, quote: string, id: string) => (map.has(id) ? m.replace(new RegExp(`${quote}${escape(id)}${quote}`), `${quote}${re(id)}${quote}`) : m)),
        })),
      };
    return q;
  };

  const triggers = src.triggers.map((t) => at({ ...t, id: re(t.id) }));
  const steps = src.steps.map((s) => at(rewriteRules({ ...s, id: re(s.id) })));
  const subs = src.subpipelines.map((x) => at({ ...x, id: re(x.id) }));
  const edges = [...target.edges];
  const key = (e: Edge) => `${e.from}\u0000${e.output ?? ""}\u0000${e.to}`;
  const have = new Set(edges.map(key));
  for (const e of src.edges) {
    const n: Edge = { ...e, from: re(e.from), to: re(e.to) };
    if (!have.has(key(n))) (have.add(key(n)), edges.push(n));
  }
  const pipeline: Pipeline = { ...target, triggers: [...target.triggers, ...triggers], steps: [...target.steps, ...steps], edges };
  if (target.subpipelines || subs.length) pipeline.subpipelines = [...subsOf(target), ...subs];
  return { pipeline, ids: order.map(re) };
}
