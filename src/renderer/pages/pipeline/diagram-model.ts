import { autoArrange } from "./layout.js";
import { W, heightOf, routeEdges, type Placed, type Route } from "./geometry.js";
import { ERROR, NEEDS_YOU, STEP_KINDS, glyphOf, outputsOf, type Pipeline } from "./types.js";

/**
 * The diagram model: boxes and routes for a pipeline config, with the editor's geometry. Pure
 * TypeScript with no DOM, shared by the app's read-only diagrams and the website's static ones.
 */

interface DEdge {
  from: string;
  to: string;
  output?: string;
}

export interface Box extends Placed {
  name: string;
  sub: string;
  cls: "d-trigger" | "d-ai" | "d-ask" | "d-step";
  glyph: string;
}

export interface DiagramInput {
  triggers?: any[];
  steps?: any[];
  edges?: DEdge[];
  /** Drawn as boxes with their lines (the editor shows tags instead; a sketch keeps every line). */
  subpipelines?: any[];
}

export interface DiagramModel {
  boxes: Box[];
  routes: Route[];
  edges: DEdge[];
  view: { x: number; y: number; w: number; h: number };
}

export const trunc = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t);

const kindOf = (k: string) => STEP_KINDS.find((x) => x.kind === k);

/** A plain description of what a box is, with no ${...} placeholders. */
export function subOf(t: any, trigger: boolean): string {
  if (trigger) return t.kind === "ai" ? "AI trigger" : t.connector ? "Trigger" : "Schedule";
  switch (t.kind) {
    case "decision":
      return `Decide · ${t.method === "ai" ? "AI" : t.method === "rule" ? "rule" : t.method === "code" ? "code" : "AI Decision Maker"}`;
    case "build":
      return "AI Work";
    case "action":
      return t.function ? `Action · ${t.function}` : "Action";
    default:
      return kindOf(t.kind)?.label ?? String(t.kind ?? "Step");
  }
}

const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * The boxes: triggers then steps. Positions are the stored x/y when every box has them or when
 * `arrange` is "stored" (a plain grid fills the gaps); otherwise Auto-arrange places the boxes.
 */
export function boxesOfPipeline(p: DiagramInput, opts: { arrange?: "auto" | "stored" } = {}): Box[] {
  const edges = p.edges ?? [];
  const used = (id: string, o: string) => edges.some((e) => e.from === id && e.output === o);
  const ts = p.triggers ?? [];
  const ss = p.steps ?? [];
  const sp = p.subpipelines ?? [];
  const all = [...ts, ...ss, ...sp];
  const stored = opts.arrange === "stored" || all.every((t) => isNum(t.x) && isNum(t.y));
  let auto: Record<string, { x: number; y: number }> = {};
  if (!stored) {
    try {
      auto = autoArrange({ triggers: ts.map((t) => ({ id: String(t.id) })), steps: ss.map((s) => ({ ...s, id: String(s.id) })), subpipelines: sp.map((x) => ({ id: String(x.id) })), edges } as unknown as Pipeline);
    } catch {
      auto = {};
    }
  }
  const pos = (t: any, dx: number, dy: number) => {
    if (stored) return { x: isNum(t.x) ? t.x : dx, y: isNum(t.y) ? t.y : dy };
    const a = auto[String(t.id)];
    return { x: isNum(t.x) ? t.x : (a?.x ?? dx), y: isNum(t.y) ? t.y : (a?.y ?? dy) };
  };
  const triggers = ts.map((t, i): Box => ({
    id: String(t.id),
    trigger: true,
    ...pos(t, 0, i * 120),
    outs: [""],
    name: String(t.name ?? t.id),
    sub: subOf(t, true),
    cls: "d-trigger",
    glyph: glyphOf("", true).glyph,
  }));
  const steps = ss.map((t, i): Box => {
    const outs = outputsOf(t).filter((o) => (o !== ERROR && o !== NEEDS_YOU) || used(String(t.id), o));
    const ai = t.kind === "build" || (t.kind === "decision" && t.method !== "rule" && t.method !== "code");
    return {
      id: String(t.id),
      trigger: false,
      ...pos(t, 240 + (i % 4) * 240, Math.floor(i / 4) * 160),
      outs,
      name: String(t.name ?? t.id),
      sub: subOf(t, false),
      cls: t.kind === "ask" ? "d-ask" : ai ? "d-ai" : "d-step",
      glyph: glyphOf(t.kind).glyph,
    };
  });
  const subs = sp.map((t, i): Box => ({
    id: String(t.id),
    trigger: false,
    ...pos(t, 0, 400 + i * 140),
    outs: [""],
    name: String(t.name ?? t.id),
    sub: "Sub-pipeline",
    cls: "d-step",
    glyph: "⇥",
  }));
  return [...triggers, ...steps, ...subs];
}

export function diagramOf(p: DiagramInput, opts: { arrange?: "auto" | "stored" } = {}): DiagramModel {
  const boxes = boxesOfPipeline(p, opts);
  const edges = (p.edges ?? []) as DEdge[];
  const routes = routeEdges(boxes, edges);
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  const grow = (x: number, y: number) => {
    x0 = Math.min(x0, x);
    y0 = Math.min(y0, y);
    x1 = Math.max(x1, x);
    y1 = Math.max(y1, y);
  };
  for (const b of boxes) {
    grow(b.x, b.y);
    grow(b.x + W, b.y + heightOf(b.outs.length));
  }
  for (const r of routes) for (const c of r.curves) for (const [x, y] of c) grow(x, y);
  if (!boxes.length) [x0, y0, x1, y1] = [0, 0, W, 60];
  const PAD = 20;
  return { boxes, routes, edges, view: { x: x0 - PAD, y: y0 - PAD, w: x1 - x0 + PAD * 2, h: y1 - y0 + PAD * 2 } };
}

/** The wiring as text, for the diagram's description. */
export function describeDiagram(m: { boxes: Box[]; edges: DEdge[] }): string {
  const name = new Map(m.boxes.map((b) => [b.id, b.name]));
  return m.edges
    .filter((e) => name.has(e.from) && name.has(e.to))
    .map((e) => `${name.get(e.from)}${e.output ? `: ${e.output}` : ""} → ${name.get(e.to)}.`)
    .join(" ");
}

export type Mark = "new" | "changed" | "error";

const stable = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** What changed between two configs, by id (x/y ignored): new, changed, and the names of the removed. */
export function diffMarks(before: DiagramInput, after: DiagramInput): { marks: Record<string, Mark>; removed: string[] } {
  const items = (p: DiagramInput) => [...(p.triggers ?? []), ...(p.steps ?? [])] as any[];
  const outEdges = (p: DiagramInput, id: string) =>
    (p.edges ?? [])
      .filter((e) => e.from === id)
      .map((e) => `${e.output ?? ""}>${e.to}`)
      .sort()
      .join("|");
  const b = new Map(items(before).map((t) => [String(t.id), t]));
  const a = new Map(items(after).map((t) => [String(t.id), t]));
  const marks: Record<string, Mark> = {};
  for (const [id, t] of a) {
    const o = b.get(id);
    if (!o) marks[id] = "new";
    else {
      const strip = (x: any) => {
        const { x: _x, y: _y, ...rest } = x;
        return stable(rest);
      };
      if (strip(o) !== strip(t) || outEdges(before, id) !== outEdges(after, id)) marks[id] = "changed";
    }
  }
  const removed = [...b].filter(([id]) => !a.has(id)).map(([, t]) => String(t.name ?? t.id));
  return { marks, removed };
}
