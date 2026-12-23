import { ERROR, type PipelineConfig } from "./graph.js";
import { reach } from "./validate.js";

/**
 * Which Joins a failed step leaves impossible to complete, worked out from the graph alone. Used to
 * stop (or hold) the other branches into them: docs/STEP-STANDARD.md, rule 7.
 */

/** Steps every path from a trigger to `id` goes through: their split started the branch that's at `id`. */
function onEveryWayTo(g: PipelineConfig, id: string, candidate: string): boolean {
  const seen = new Set<string>([candidate]);
  const todo = g.triggers.map((t) => t.id);
  while (todo.length) {
    const x = todo.pop()!;
    if (seen.has(x)) continue;
    if (x === id) return false;
    seen.add(x);
    for (const e of g.edges) if (e.from === x) todo.push(e.to);
  }
  return true;
}

/** Steps with an output that leads to more than one step. */
function splits(g: PipelineConfig): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  for (const e of g.edges) {
    const k = `${e.from}\n${e.output ?? ""}`;
    if (seen.has(k)) out.add(e.from);
    seen.add(k);
  }
  return out;
}

/**
 * Every step a branch at `from` can still get to by way of `start`. A line back to the split that
 * branch came from starts the whole split over, so nothing past it counts: those are new branches.
 */
function ahead(g: PipelineConfig, from: string, start: string[], past: (id: string) => boolean = () => true): Set<string> {
  const split = splits(g);
  const seen = new Set<string>();
  const todo = [...start];
  while (todo.length) {
    const id = todo.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!past(id) || (id !== from && split.has(id) && reach(g, [id]).has(from) && onEveryWayTo(g, from, id))) continue;
    for (const e of g.edges) if (e.from === id) todo.push(e.to);
  }
  return seen;
}

/**
 * The Joins that can't complete once `step` has failed: those its own outputs lead to, with "If a
 * branch fails" on Stop the others, that its `error` line doesn't lead on to. `stopped`: you
 * stopped the branch, so its `error` line isn't followed.
 */
export function brokenJoins(g: PipelineConfig, step: string, stopped = false): string[] {
  const steps = new Map(g.steps.map((s) => [s.id, s]));
  const isJoin = (id: string) => steps.get(id)?.kind === "join";
  const lets = (id: string) => isJoin(id) && steps.get(id)!.onFailure === "continue";
  const out = (error: boolean) => g.edges.filter((e) => e.from === step && (e.output === ERROR) === error).map((e) => e.to);
  // A Join that lets the others finish goes on without this branch, so nothing past it is lost.
  const mine = ahead(g, step, out(false), (id) => !lets(id));
  const joins = [...mine].filter((id) => isJoin(id) && !lets(id));
  if (!joins.length || stopped) return joins;
  const handled = ahead(g, step, out(true));
  return joins.filter((id) => !handled.has(id));
}

/** Whether a branch now at `at` is on its way to (or waiting at) one of `joins`. */
export function headsFor(g: PipelineConfig, at: string, joins: string[]): boolean {
  if (!joins.length) return false;
  const a = ahead(g, at, [at]);
  return joins.some((j) => a.has(j));
}
