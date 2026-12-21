import { parse } from "yaml";
import { outOf, type Edge, type Pipeline } from "./types.js";

/** How a box or a line differs between two versions of a pipeline. */
export type Mark = "added" | "removed" | "changed";

/** Marks for one drawing: boxes by id, lines by `<from>:<output>-><to>`. */
export interface Marks {
  boxes: Record<string, Mark>;
  edges: Record<string, Mark>;
}

/** One change, said in words, for the list beside the drawing. */
export interface Change {
  mark: Mark;
  text: string;
}

export interface PipelineDiff {
  /** The drawing of the pipeline now: what goes is red, what changes is amber. */
  before: Marks;
  /** The drawing after: what comes is green, what changes is amber. */
  after: Marks;
  changes: Change[];
}

export const lineKey = (e: Edge) => `${e.from}:${e.output ?? ""}->${e.to}`;

/** Where a box is drawn, and its description (often written by AI), aren't changes to what it does (as for `edited`). */
const PLACE = new Set(["x", "y", "description"]);
/** Pipeline fields that stay the same in an upgrade, or are drawn as boxes and lines. */
const NOT_SETTINGS = new Set(["id", "name", "description", "project", "running", "unreviewed", "origin", "triggers", "steps", "edges", "subpipelines"]);

/** Field names in words, for "Changed: …". Others show as they are. */
const LABELS: Record<string, string> = {
  prompt: "prompt",
  model: "model",
  outputs: "outputs",
  description: "description",
  name: "name",
  kind: "kind",
  connector: "connection",
  query: "what it watches",
  intervalSec: "how often it checks",
  everySec: "how often",
  at: "times",
  days: "days",
  function: "function",
  tool: "action",
  input: "input",
  config: "settings",
  grants: "permissions",
  workspace: "workspace",
  tools: "tools",
  skills: "skills",
  question: "question",
  checklist: "checklist",
  retries: "retries",
  maxItems: "most items at once",
  requirements: "code host requirements",
  writes: "fields it writes",
  save: "fields it saves",
  until: "until",
  waitSec: "wait",
  disabled: "turned off",
  color: "color",
};
const label = (k: string) => LABELS[k] ?? k;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The fields that differ, place left out. */
function changedFields(a: Record<string, unknown>, b: Record<string, unknown>, skip: Set<string>): string[] {
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !skip.has(k));
  return keys.filter((k) => !same(a[k], b[k]));
}

type Thing = { id: string; name?: string; x?: number; y?: number };

/**
 * What changes between two versions of a pipeline: the boxes (triggers, steps, sub-pipelines) by id,
 * the lines by their ends and output, and the pipeline's own settings.
 */
export function diffPipelines(before: Pipeline, after: Pipeline): PipelineDiff {
  const b: Marks = { boxes: {}, edges: {} };
  const a: Marks = { boxes: {}, edges: {} };
  const changes: Change[] = [];
  const nameIn = (p: Pipeline, id: string) => {
    const x = [...p.triggers, ...p.steps, ...(p.subpipelines ?? [])].find((t) => t.id === id) as Thing | undefined;
    return x?.name || id;
  };

  const boxes = (what: string, olds: Thing[], news: Thing[]) => {
    const oldById = new Map(olds.map((x) => [x.id, x]));
    const newById = new Map(news.map((x) => [x.id, x]));
    for (const n of news) {
      const o = oldById.get(n.id);
      if (!o) {
        a.boxes[n.id] = "added";
        changes.push({ mark: "added", text: `New ${what}: ${n.name || n.id}` });
        continue;
      }
      const f = changedFields(o as Record<string, unknown>, n as Record<string, unknown>, PLACE);
      if (!f.length) continue;
      a.boxes[n.id] = b.boxes[n.id] = "changed";
      const was = o.name && n.name && o.name !== n.name ? ` (was ${o.name})` : "";
      changes.push({ mark: "changed", text: `Changed ${what}: ${n.name || n.id}${was}: ${f.map(label).join(", ")}` });
    }
    for (const o of olds)
      if (!newById.has(o.id)) {
        b.boxes[o.id] = "removed";
        changes.push({ mark: "removed", text: `Removed ${what}: ${o.name || o.id}` });
      }
  };
  boxes("trigger", before.triggers, after.triggers);
  boxes("step", before.steps, after.steps);
  boxes("sub-pipeline", before.subpipelines ?? [], after.subpipelines ?? []);

  // A line is the same when it leaves by the same output, named or not (the mark is keyed as drawn).
  const same_ = (p: Pipeline, e: Edge) => `${e.from}:${outOf(p, e)}->${e.to}`;
  const oldLines = new Set(before.edges.map((e) => same_(before, e)));
  const newLines = new Set(after.edges.map((e) => same_(after, e)));
  const line = (p: Pipeline, e: Edge) => `${nameIn(p, e.from)}${e.output ? ` (${e.output})` : ""} → ${nameIn(p, e.to)}`;
  for (const e of after.edges)
    if (!oldLines.has(same_(after, e))) {
      a.edges[lineKey(e)] = "added";
      changes.push({ mark: "added", text: `New line: ${line(after, e)}` });
    }
  for (const e of before.edges)
    if (!newLines.has(same_(before, e))) {
      b.edges[lineKey(e)] = "removed";
      changes.push({ mark: "removed", text: `Removed line: ${line(before, e)}` });
    }

  const settings = changedFields(before as unknown as Record<string, unknown>, after as unknown as Record<string, unknown>, NOT_SETTINGS);
  if (settings.length) changes.push({ mark: "changed", text: `Changed pipeline settings: ${settings.map(label).join(", ")}` });

  // New things first, then changes, then what goes, as a reader takes them in.
  const order: Record<Mark, number> = { added: 0, changed: 1, removed: 2 };
  changes.sort((x, y) => order[x.mark] - order[y.mark]);
  return { before: b, after: a, changes };
}

/** A pipeline's YAML (as pipeline.upgrade's dry run gives it), ready to compare and draw; null when it can't be read. */
export function pipelineOf(text: string): Pipeline | null {
  let o: Partial<Pipeline> | null;
  try {
    o = parse(text) as Partial<Pipeline> | null;
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  return { id: "", name: "", running: false, retries: [], ...o, triggers: o.triggers ?? [], steps: o.steps ?? [], edges: o.edges ?? [] } as Pipeline;
}
