import { parse } from "yaml";
import type { DiagramInput } from "../pages/pipeline/diagram-model.js";

/** The fence language the Assistant and the designer write a flow sketch in. */
export const SKETCH_LANG = "night-shift-pipeline";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const withId = (v: unknown) => Array.isArray(v) && v.every((x) => isObj(x) && typeof x.id === "string");

/** The sketch's pipeline when its text is a plausible one, else null. */
export function readSketch(text: string): (DiagramInput & { name?: string }) | null {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch {
    return null;
  }
  if (!isObj(doc) || !withId(doc.steps) || !withId(doc.triggers ?? [])) return null;
  const edges = doc.edges ?? [];
  if (!Array.isArray(edges) || !edges.every((e) => isObj(e) && typeof e.from === "string" && typeof e.to === "string" && (e.output === undefined || typeof e.output === "string"))) return null;
  return { name: typeof doc.name === "string" ? doc.name : undefined, triggers: (doc.triggers ?? []) as any[], steps: doc.steps as any[], edges: edges as any[], ...(Array.isArray(doc.subpipelines) ? { subpipelines: doc.subpipelines.filter((x: unknown) => isObj(x) && typeof (x as any).id === "string") as any[] } : {}) };
}
