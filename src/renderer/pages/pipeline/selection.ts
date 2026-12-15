import { boxHeight, snap, W } from "./geometry.js";
import { subMembers, subsOf, withoutSub, type Edge, type Pipeline } from "./types.js";

/** What is selected on the canvas: one box, several, a line, or nothing (re-exported by GraphCanvas). */
export type Sel = { kind: "step" | "trigger" | "sub"; id: string } | { kind: "boxes"; ids: string[] } | { kind: "edge"; edge: Edge } | null;

/**
 * What the canvas's selection covers, and what moving or deleting several boxes does to a
 * pipeline. Pure, so it can be tested without drawing the canvas.
 */

type Kind = "step" | "trigger" | "sub";
type Spot = { x: number; y: number };

/** The ids of the boxes a selection covers (a line covers none). */
export function selIds(sel: Sel): string[] {
  if (!sel || sel.kind === "edge") return [];
  return sel.kind === "boxes" ? sel.ids : [sel.id];
}

/** The selection of these ids: none, a single box as its own kind, or several. */
export function selOf(ids: string[], kindOf: (id: string) => Kind): Sel {
  const one = [...new Set(ids)];
  if (!one.length) return null;
  if (one.length === 1) return { kind: kindOf(one[0]!), id: one[0]! };
  return { kind: "boxes", ids: one };
}

/** Adds the ids to the selection, or takes them all out when they are all in it already. */
export function toggle(sel: Sel, ids: string[], kindOf: (id: string) => Kind): Sel {
  const have = selIds(sel);
  const all = ids.length > 0 && ids.every((id) => have.includes(id));
  return selOf(all ? have.filter((id) => !ids.includes(id)) : [...have, ...ids], kindOf);
}

/** The ids of the boxes a rectangle touches (any overlap counts). */
export function boxesIn(boxes: { id: string; x: number; y: number; outs: string[] }[], rect: { x: number; y: number; w: number; h: number }): string[] {
  return boxes.filter((b) => b.x <= rect.x + rect.w && rect.x <= b.x + W && b.y <= rect.y + rect.h && rect.y <= b.y + boxHeight(b)).map((b) => b.id);
}

/** A sub-pipeline's marker and the steps in its frame. */
export const frameIds = (p: Pipeline, subId: string): string[] => [subId, ...subMembers(p, subId)];

/**
 * Where each id goes when the grabbed box is dragged to `to`: that box's new top-left is snapped to
 * the grid, and every box moves by the same step, so their spacing stays exactly as it was.
 */
export function moveBy(boxes: { id: string; x: number; y: number }[], ids: string[], grabbed: string, to: Spot): Record<string, Spot> {
  const g = boxes.find((b) => b.id === grabbed);
  if (!g) return {};
  const dx = snap(to.x) - g.x;
  const dy = snap(to.y) - g.y;
  const out: Record<string, Spot> = {};
  for (const id of new Set(ids)) {
    const b = boxes.find((x) => x.id === id);
    if (b) out[id] = { x: b.x + dx, y: b.y + dy };
  }
  return out;
}

/** The pipeline with those boxes (triggers, steps, sub-pipelines) at their new places. */
export function applyMoves(p: Pipeline, moves: Record<string, Spot>): Pipeline {
  const at = <T extends { id: string }>(x: T): T => (moves[x.id] ? { ...x, ...moves[x.id] } : x);
  return { ...p, steps: p.steps.map(at), triggers: p.triggers.map(at), ...(p.subpipelines ? { subpipelines: p.subpipelines.map(at) } : {}) };
}

/** The pipeline without these boxes: a sub-pipeline's lines are drawn again first, then every line to or from a step or trigger goes. */
export function withoutBoxes(p: Pipeline, ids: string[]): Pipeline {
  const gone = new Set(ids);
  let q = p;
  for (const x of subsOf(p)) if (gone.has(x.id)) q = withoutSub(q, x.id);
  return { ...q, steps: q.steps.filter((s) => !gone.has(s.id)), triggers: q.triggers.filter((t) => !gone.has(t.id)), edges: q.edges.filter((e) => !gone.has(e.from) && !gone.has(e.to)) };
}
