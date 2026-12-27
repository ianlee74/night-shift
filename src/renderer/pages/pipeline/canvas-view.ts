import type { Box } from "./boxes.js";
import { boxHeight, W, type Pt } from "./geometry.js";
import { outOf, subsOf, type Edge, type Pipeline } from "./types.js";

/** Where things on the canvas are in its window: its origin, zoom, and moving about by keyboard. Pure, so it can be tested without drawing it. */

export const PAD = 40;

/** What is added to a graph position to place it on the drawing, so the leftmost and topmost things stay on it. */
export function originOf(boxes: { x: number; y: number }[], points: Pt[] = []): { ox: number; oy: number } {
  const xs = [...boxes.map((b) => b.x), ...points.map((p) => p[0])];
  const ys = [...boxes.map((b) => b.y), ...points.map((p) => p[1])];
  return { ox: PAD - Math.min(0, ...xs), oy: PAD - Math.min(0, ...ys) };
}

/** The graph position under the pointer. */
export function pointAt(e: { clientX: number; clientY: number }, view: { left: number; top: number; scrollLeft: number; scrollTop: number }, origin: { ox: number; oy: number }, zoom: number): { x: number; y: number } {
  return { x: (e.clientX - view.left + view.scrollLeft) / zoom - origin.ox, y: (e.clientY - view.top + view.scrollTop) / zoom - origin.oy };
}

export const ZOOMS = [0.25, 0.35, 0.5, 0.65, 0.8, 1, 1.25, 1.5];

/** The next zoom in or out from any zoom (Fit gives ones between the steps). */
export function nextZoom(zoom: number, by: 1 | -1): number {
  const E = 0.001;
  return (by > 0 ? ZOOMS.find((z) => z > zoom + E) : ZOOMS.findLast((z) => z < zoom - E)) ?? zoom;
}

/** The zoom that shows all of a drawing, never larger than life. */
export function fitZoom(drawing: { w: number; h: number }, view: { w: number; h: number }): number {
  if (!drawing.w || !drawing.h || !view.w || !view.h) return 1;
  return Math.max(ZOOMS[0]!, Math.min(1, Math.floor(Math.min(view.w / drawing.w, view.h / drawing.h) * 100) / 100));
}

/** The scroll position that keeps what is at `at` (pixels from the window's edge) in place over a zoom. */
export const scrollAfterZoom = (scroll: number, at: number, from: number, to: number) => Math.max(0, ((scroll + at) / from) * to - at);

const byPlace = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x - b.x || a.y - b.y;

/** The box an arrow key goes to from `id` (Home and End: the first and last), or null when there is none that way. */
export function boxTowards(boxes: { id: string; x: number; y: number; outs: string[] }[], id: string, key: string): string | null {
  const order = [...boxes].sort(byPlace);
  if (key === "Home") return order[0]?.id ?? null;
  if (key === "End") return order.at(-1)?.id ?? null;
  const from = boxes.find((b) => b.id === id);
  const dir = ({ ArrowRight: [1, 0], ArrowLeft: [-1, 0], ArrowDown: [0, 1], ArrowUp: [0, -1] } as Record<string, [number, number]>)[key];
  if (!from || !dir) return null;
  const mid = (b: { x: number; y: number; outs: string[] }) => ({ x: b.x + W / 2, y: b.y + boxHeight(b) / 2 });
  const a = mid(from);
  let best: { id: string; far: number } | null = null;
  for (const b of order) {
    if (b.id === id) continue;
    const c = mid(b);
    const along = (c.x - a.x) * dir[0] + (c.y - a.y) * dir[1];
    const across = Math.abs((c.x - a.x) * dir[1]) + Math.abs((c.y - a.y) * dir[0]);
    if (along <= 0) continue;
    // Straight ahead beats nearer but off to the side.
    const far = along + across * 2;
    if (!best || far < best.far) best = { id: b.id, far };
  }
  return best?.id ?? null;
}

/** A box in words, for a screen reader. */
export function boxName(b: Box, state: { problem?: boolean; counts?: Record<string, number> } = {}): string {
  const said: Record<string, string> = { running: "running", ready: "waiting", paused: "paused", needs_you: "need you", joined: "joined" };
  const n = Object.entries(state.counts ?? {}).filter(([k, v]) => v > 0 && said[k]);
  return [b.title, b.marker ? b.sub : (b.kind ?? ""), b.disabled ? "turned off" : "", state.problem ? "has a problem" : "", b.note ? "has a customization note" : "", ...n.map(([k, v]) => `${v} ${said[k]}`)].filter(Boolean).join(", ");
}

export interface OutlineRow {
  id: string;
  box: Box;
  /** Where each of its lines goes: the output ("" for a box with one unnamed way out) and the boxes it leads to. */
  goes: { output: string; to: string[] }[];
}

/** The pipeline as a list, in the order a reader takes the canvas in. Outputs that lead nowhere are left out. */
export function outline(p: Pipeline, boxes: Box[]): OutlineRow[] {
  const title = new Map(boxes.map((b) => [b.id, b.title]));
  const start = new Set(p.triggers.map((t) => t.id));
  const subs = new Set(subsOf(p).map((x) => x.id));
  const rank = (b: Box) => (start.has(b.id) ? 0 : subs.has(b.id) ? 2 : 1);
  return [...boxes]
    .sort((a, b) => rank(a) - rank(b) || byPlace(a, b))
    .map((box) => {
      const goes = new Map<string, string[]>();
      for (const e of p.edges) if (e.from === box.id) goes.set(outOf(p, e), [...(goes.get(outOf(p, e)) ?? []), title.get(e.to) ?? e.to]);
      return { id: box.id, box, goes: [...goes].map(([output, to]) => ({ output, to })) };
    });
}

/** Everything the lines' paths depend on, so they are worked out again only when one of these changes, not at each key typed in a prompt. */
export const routeKey = (boxes: { id: string; trigger: boolean; x: number; y: number; outs: string[] }[], edges: Edge[]): string =>
  JSON.stringify([boxes.map((b) => [b.id, b.trigger, b.x, b.y, b.outs]), edges.map((e) => [e.from, e.output ?? null, e.to])]);

export const INSPECTOR = { min: 280, usual: 380, max: 760 };
/** Room the canvas keeps beside the inspector. */
const CANVAS_MIN = 320;
/** A canvas page narrower than this folds the Add panel. */
export const NARROW = 1000;

/** The inspector's width: the one asked for, or about a third of a narrow page, always leaving the canvas room. */
export function inspectorWidth(asked: number | null, page: number, tools: number): number {
  const most = Math.max(INSPECTOR.min, Math.min(INSPECTOR.max, page - tools - CANVAS_MIN));
  return Math.round(Math.max(INSPECTOR.min, Math.min(most, asked ?? Math.min(INSPECTOR.usual, page * 0.38))));
}
