import { parse } from "yaml";
import { boxes } from "./boxes.js";
import { bypasses } from "./bypass.js";
import { routeEdges } from "./geometry.js";
import { autoArrange } from "./layout.js";
import { subsOf, type Pipeline } from "./types.js";

/**
 * Reads a pipeline file into something the canvas can draw. The file may be half typed (a list with an
 * empty item, a name that is still a mapping), so nothing in it is trusted to have its proper shape:
 * what can't be drawn is left out and said in `problem`.
 */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Fields the drawing reads, by the shape it needs them in. Others pass as they are: they aren't drawn. */
const TEXT = ["name", "description", "customizationNote", "kind", "method", "mode", "prompt", "modelClass", "model", "function", "connector", "tool", "else", "color", "session"];
const NUMBER = ["x", "y", "everySec", "intervalSec", "perRun"];
const LIST = ["outputs", "at", "days", "monthDays", "months"];

function clean(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...o };
  for (const k of TEXT) if (out[k] !== undefined && typeof out[k] !== "string") typeof out[k] === "number" ? (out[k] = String(out[k])) : delete out[k];
  for (const k of NUMBER) if (typeof out[k] !== "number" || !Number.isFinite(out[k])) delete out[k];
  for (const k of LIST) if (out[k] !== undefined) out[k] = Array.isArray(out[k]) ? (out[k] as unknown[]).filter((x) => typeof x === "string" || typeof x === "number").map((x) => (typeof x === "number" && k === "outputs" ? String(x) : x)) : undefined;
  if (out.rules !== undefined) out.rules = Array.isArray(out.rules) ? out.rules.filter((r) => isObj(r) && typeof r.then === "string") : undefined;
  return out;
}

export function readDrawing(text: string): { pipeline: Pipeline | null; problem?: string } {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (e) {
    return { pipeline: null, problem: `This isn't valid YAML yet: ${(e as Error).message.split("\n")[0]}` };
  }
  const list = isObj(doc) ? doc.pipelines : undefined;
  const first = Array.isArray(list) ? list[0] : undefined;
  if (!isObj(first)) return { pipeline: null, problem: "There's no pipeline in this yet (a pipeline file has a pipelines: list)." };

  const left: string[] = [];
  const seen = new Set<string>();
  const things = (key: "triggers" | "steps" | "subpipelines", one: string) => {
    const v = first[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) return left.push(`${key} isn't a list`), [];
    return v.flatMap((x: unknown, i) => {
      const why = !isObj(x) || x.id === undefined || x.id === null || x.id === "" ? "has no id" : typeof x.id !== "string" && typeof x.id !== "number" ? "has an id that isn't text" : seen.has(String(x.id)) ? `has the id ${String(x.id)}, which is taken` : key === "steps" && typeof x.kind !== "string" ? "has no kind" : null;
      if (why) return left.push(`${one} ${i + 1} ${why}`), [];
      const id = String((x as { id: unknown }).id);
      seen.add(id);
      const c = clean(x as Record<string, unknown>);
      return [{ ...c, id, ...(key === "triggers" ? { kind: c.kind ?? "connector" } : { name: c.name ?? id }) }];
    });
  };
  const triggers = things("triggers", "trigger");
  const steps = things("steps", "step");
  const subpipelines = things("subpipelines", "sub-pipeline");
  const edges = (Array.isArray(first.edges) ? first.edges : []).flatMap((e: unknown, i: number) => {
    if (!isObj(e) || !seen.has(String(e.from)) || !seen.has(String(e.to))) return left.push(`line ${i + 1} doesn't join two boxes`), [];
    return [{ from: String(e.from), ...(e.output === undefined || e.output === null || isObj(e.output) ? {} : { output: String(e.output) }), to: String(e.to) }];
  });
  if (first.edges !== undefined && first.edges !== null && !Array.isArray(first.edges)) left.push("edges isn't a list");
  const problem = left.length ? `Left out of the drawing: ${left.slice(0, 3).join("; ")}${left.length > 3 ? `; and ${left.length - 3} more` : ""}.` : undefined;
  const named = clean(first);
  const p = { ...first, id: typeof first.id === "string" && first.id ? first.id : "preview", name: named.name ?? "", description: named.description, running: false, retries: [], triggers, steps, edges, ...(subpipelines.length ? { subpipelines } : { subpipelines: undefined }) } as unknown as Pipeline;
  try {
    const placed = arranged(p);
    // Everything the canvas works out from it, here where a surprise can be caught.
    const all = boxes(placed);
    routeEdges(all, placed.edges);
    bypasses(placed, all);
    return { pipeline: placed, ...(problem ? { problem } : {}) };
  } catch (e) {
    return { pipeline: null, problem: `This can't be drawn yet: ${(e as Error).message}` };
  }
}

/** The first pipeline in a pipeline file, drawn-ready (positions filled in), or null when it isn't one. */
export const drawable = (text: string): Pipeline | null => readDrawing(text).pipeline;

/** Boxes without a place get one from the auto-arrange. */
export function arranged(p: Pipeline): Pipeline {
  if (![...p.triggers, ...p.steps, ...subsOf(p)].some((b) => b.x === undefined || b.y === undefined)) return p;
  const at = autoArrange(p);
  return { ...p, triggers: p.triggers.map((t) => ({ ...t, ...(at[t.id] ?? {}) })), steps: p.steps.map((s) => ({ ...s, ...(at[s.id] ?? {}) })), ...(p.subpipelines ? { subpipelines: p.subpipelines.map((x) => ({ ...x, ...(at[x.id] ?? {}) })) } : {}) };
}
