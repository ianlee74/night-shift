/**
 * The pipeline graph as the pages read and write it: the engine's own shapes (src/core/graph.ts),
 * as far as the pages use them. Unknown keys are kept as they are when a step is edited.
 */

export type StepKind = "decision" | "build" | "action" | "monitor" | "ask" | "join" | "wait";
export type ToolGroup = "start" | "decide" | "do" | "wait";
export const STEP_KINDS: { kind: StepKind; label: string; help: string; group: Exclude<ToolGroup, "start">; glyph: string }[] = [
  { kind: "decision", label: "Decide", help: "Decides which way an item goes: by AI, an AI decision maker, a rule, or code.", group: "decide", glyph: "◆" },
  { kind: "build", label: "AI Work", help: "AI makes something: one answer, or an agent run in a folder or git worktree.", group: "do", glyph: "✦" },
  { kind: "action", label: "Action", help: "One write to a connection (post, comment, create), or reply to where it came from.", group: "do", glyph: "➤" },
  { kind: "monitor", label: "Monitor", help: "Checks something until a rule picks an output (a PR merged, a ticket closed).", group: "wait", glyph: "◷" },
  { kind: "ask", label: "Ask me", help: "Stops and asks you; your choice is the way it goes on.", group: "decide", glyph: "?" },
  { kind: "join", label: "Join", help: "Waits for side-by-side branches and goes on as one.", group: "wait", glyph: "⋈" },
  { kind: "wait", label: "Wait", help: "Waits a while, or until a time.", group: "wait", glyph: "◔" },
];
/** The Trigger entry of the Add panel (it isn't a step kind). */
export const TRIGGER_TOOL = { label: "Trigger", glyph: "↯", help: "Where items come from: a connection's new work, or a schedule." };
/**
 * The icon a canvas box shows at the top right of its header and the kind it names on hover: the same
 * glyph as the Add panel's entry, so the canvas and the panel always match. An unknown kind gets "•".
 */
export function glyphOf(kind: string, trigger = false): { glyph: string; label: string } {
  if (trigger) return { glyph: TRIGGER_TOOL.glyph, label: TRIGGER_TOOL.label };
  const k = STEP_KINDS.find((x) => x.kind === kind);
  return k ? { glyph: k.glyph, label: k.label } : { glyph: "•", label: kind };
}
/** The Sub-pipeline entry of the Add panel. */
export const SUB_TOOL = { label: "Sub-pipeline", glyph: "⇥", help: "A named marker for steps many outputs share (errors, say): send outputs to it without drawing every line." };
/** The Add panel's groups, in order, each with its step kinds (the Start group holds the Trigger). */
export const TOOL_GROUPS: { group: ToolGroup; label: string; kinds: StepKind[] }[] = [
  { group: "start", label: "Start", kinds: [] },
  { group: "decide", label: "Decide", kinds: ["decision", "ask"] },
  { group: "do", label: "Do", kinds: ["build", "action"] },
  { group: "wait", label: "Wait and watch", kinds: ["monitor", "wait", "join"] },
];

export interface Rule {
  if: string;
  then: string;
}
export interface Grant {
  connector: string;
  access?: "read";
}
export interface Step {
  id: string;
  name: string;
  kind: StepKind;
  description?: string;
  /** Your own note on how it differs from the sample. */
  customizationNote?: string;
  method?: "ai" | "decider" | "rule" | "code";
  prompt?: string;
  rules?: Rule[];
  else?: string;
  code?: { module?: string; script?: string; timeoutSec?: number };
  outputs?: string[];
  writes?: Record<string, unknown>;
  reads?: string[];
  modelClass?: string;
  model?: string;
  modelOnly?: boolean;
  grants?: Grant[];
  mode?: "text" | "agent";
  workspace?: { type: "folder" } | { type: "git"; connector: string; repo?: string; branchPrefix?: string; branch?: string } | { type: "repo"; connector: string; repo?: string };
  tools?: string[];
  /** Agent AI Work: plugin skills it may use (plugin@marketplace:skill, plugin@marketplace, or all). */
  skills?: string[];
  function?: string;
  connector?: string;
  tool?: string;
  input?: unknown;
  save?: Record<string, string>;
  config?: unknown;
  everySec?: number;
  question?: string;
  checklist?: string[];
  preview?: { command: string; args?: string[] };
  session?: string;
  /** Ask me: a field of type questions to show as option buttons, and the output taken once all are answered. */
  questions?: string;
  goOn?: string;
  /** Ask me: also ask in a comment on the item's source, and take replies there as answers. */
  onSource?: boolean;
  join?: "active" | "all";
  /** Join, when a branch on its way here fails: left out means stop. */
  onFailure?: "stop" | "continue";
  waitSec?: number;
  until?: string;
  pauseBefore?: boolean;
  disabled?: boolean;
  retries?: number[];
  preset?: { id: string; hash: string };
  x?: number;
  y?: number;
}
export interface Trigger {
  id: string;
  name?: string;
  /** What it watches for and why; shown when you hover over it. */
  description?: string;
  /** Your own note on how it differs from the sample. */
  customizationNote?: string;
  kind: "connector" | "schedule" | "ai";
  connector?: string;
  prompt?: string;
  modelClass?: string;
  model?: string;
  modelOnly?: boolean;
  perRun?: number;
  query?: unknown;
  intervalSec?: number;
  changedItems?: "ignore" | "new" | "append";
  whenBack?: "new" | "ignore";
  hidePrevious?: boolean;
  untrusted?: "skip" | "ask" | "take";
  everySec?: number;
  at?: string[];
  days?: string[];
  monthDays?: (number | "last")[];
  months?: string[];
  tool?: string;
  input?: unknown;
  items?: string;
  filter?: string;
  key?: string;
  title?: string;
  save?: Record<string, string>;
  repeat?: { mode: "cooldown" | "needs-you"; cooldownMin?: number };
  writes?: Record<string, unknown>;
  x?: number;
  y?: number;
}
export interface Edge {
  from: string;
  output?: string;
  to: string;
}
/** A sub-pipeline: a named marker. Lines to it show as a tag on the output; lines from it lead on (graph.ts `Subpipeline`). */
export interface Subpipeline {
  id: string;
  name: string;
  /** #rrggbb; left out: a suggested color by its place in the list (`subColor`). */
  color?: string;
  /** "cancelled": the When cancelled path, run after the undo when an item is cancelled. */
  when?: "cancelled";
  x?: number;
  y?: number;
}
export interface Pipeline {
  id: string;
  name: string;
  description?: string;
  project?: string;
  running: boolean;
  /** Added from a sample or copied, and not marked reviewed yet: it can't be started until it is. */
  unreviewed?: true;
  /** The sample it was added from, its version then and the setup answers. Set by Night Shift; a save keeps it. */
  origin?: { sample: string; version: number; answers: Record<string, string>; connectors?: Record<string, string> };
  /** Most items worked on at once; left out: no limit. */
  maxItems?: number;
  triggers: Trigger[];
  steps: Step[];
  edges: Edge[];
  subpipelines?: Subpipeline[];
  retries: number[];
  /** What it needs set up on its code host, beyond what is worked out from it. */
  requirements?: { connector: string; label?: string; issueType?: string; repo?: string; color?: string; description?: string }[];
}

/** The output a line leaves by: its own, or (left out) the step's one own output; "" from a trigger or sub-pipeline. */
export function outOf(p: Pipeline, e: Edge): string {
  if (e.output) return e.output;
  const s = p.steps.find((x) => x.id === e.from);
  return s ? (outputsOf(s).find((o) => o !== ERROR && o !== NEEDS_YOU) ?? "") : "";
}

/** Colors offered for sub-pipelines: the app's own tones, bright enough to read on the dark canvas. */
export const SUB_COLORS: { color: string; name: string }[] = [
  { color: "#ff8a7a", name: "Coral" },
  { color: "#f0b860", name: "Amber" },
  { color: "#6fd3a0", name: "Green" },
  { color: "#8ea6ff", name: "Blue" },
  { color: "#b49cff", name: "Violet" },
  { color: "#f08bbf", name: "Pink" },
  { color: "#5cc8d0", name: "Teal" },
  { color: "#9aa3b2", name: "Slate" },
];

/** A sub-pipeline's color: its own, or a suggested one by its place in the list. */
export function subColor(p: { subpipelines?: Subpipeline[] }, id: string): string {
  const all = subsOf(p);
  const i = Math.max(0, all.findIndex((x) => x.id === id));
  return all[i]?.color ?? SUB_COLORS[i % SUB_COLORS.length]!.color;
}

/** The color for a new sub-pipeline: the first suggested one no other sub-pipeline shows. */
export function nextSubColor(p: { subpipelines?: Subpipeline[] }): string {
  const used = new Set(subsOf(p).map((x) => subColor(p, x.id).toLowerCase()));
  return (SUB_COLORS.find((c) => !used.has(c.color)) ?? SUB_COLORS[subsOf(p).length % SUB_COLORS.length]!).color;
}

/** The pipeline's sub-pipelines (none: an empty list). */
export const subsOf = (p: { subpipelines?: Subpipeline[] }): Subpipeline[] => p.subpipelines ?? [];

/**
 * The lines items take: each line into a sub-pipeline replaced by lines to the step(s) it leads to
 * (graph.ts `flattenSubpipelines`).
 */
export function flatEdges(p: { edges: Edge[]; subpipelines?: Subpipeline[] }): Edge[] {
  const subs = new Set(subsOf(p).map((x) => x.id));
  if (!subs.size) return p.edges;
  const leadsTo = (sub: string, seen: Set<string>): string[] =>
    p.edges.filter((e) => e.from === sub).flatMap((e) => (!subs.has(e.to) ? [e.to] : seen.has(e.to) ? [] : leadsTo(e.to, new Set([...seen, e.to]))));
  const out: Edge[] = [];
  const have = new Set<string>();
  for (const e of p.edges) {
    if (subs.has(e.from)) continue;
    for (const to of subs.has(e.to) ? leadsTo(e.to, new Set([e.to])) : [e.to]) {
      const k = `${e.from}:${e.output ?? ""}->${to}`;
      if (!have.has(k)) (have.add(k), out.push({ ...e, to }));
    }
  }
  return out;
}

/** A pipeline with one sub-pipeline taken out: its hidden lines drawn again as plain lines. */
export function withoutSub(p: Pipeline, id: string): Pipeline {
  const left = { ...p, subpipelines: subsOf(p).filter((x) => x.id !== id) };
  const one = { edges: p.edges, subpipelines: subsOf(p).filter((x) => x.id === id) };
  return { ...left, edges: flatEdges(one) };
}

/**
 * The steps drawn inside a sub-pipeline's box: those its drawn lines lead to, except steps a
 * trigger also reaches without going through a sub-pipeline (those belong to the main flow).
 */
export function subMembers(p: Pipeline, subId: string): string[] {
  const subs = new Set(subsOf(p).map((x) => x.id));
  const walk = (start: string[]) => {
    const seen = new Set<string>();
    const todo = [...start];
    while (todo.length) {
      const id = todo.pop()!;
      for (const e of p.edges) if (e.from === id && !subs.has(e.to) && !seen.has(e.to)) (seen.add(e.to), todo.push(e.to));
    }
    return seen;
  };
  const main = walk(p.triggers.map((t) => t.id));
  return [...walk([subId])].filter((id) => !main.has(id));
}

export interface Problem {
  level: "error" | "warning";
  message: string;
  at?: string;
}

/** A trigger's last and next check (ms), from `pipeline.live`. */
export interface TriggerTimes {
  last: number | null;
  next: number | null;
  checking: boolean;
  /** Its connection hears about new work live (Slack's Socket Mode, a watched folder): no interval or countdown is shown. */
  live?: boolean;
  /** Not checked until the pipeline has space for more work (its Most items at once). */
  held?: boolean;
  /** The connection the saved trigger watches. */
  connector?: string;
  /** What its last check skipped because the authors can't write to the repo. */
  skipped?: { count: number; sample: { ref: string; author: string }[] };
}

export interface LiveItem {
  id: number;
  title: string;
  n: number;
}

export interface VersionRow {
  version: number;
  label: string;
  major: number;
  minor: number;
  at: number;
  source: string;
  note: string | null;
  items: number;
  current: boolean;
}
export interface CompareColumn {
  key: string;
  label: string;
  versions: number[];
  items: { finished: number; done: number; failed: number; test: number; successRate: number | null; avgUsd: number; p90Usd: number; totalUsd: number; avgRunMs: number; p90RunMs: number; avgWallMs: number; first: number | null; last: number | null };
  steps: Record<string, { runs: number; avgMs: number; p90Ms: number; avgUsd: number; errors: number }>;
}

/** Whole-pipeline totals of work items (not branches); done and failed are the last 24 hours. */
export interface LiveSummary {
  active: number;
  running: number;
  waiting: number;
  needsYou: number;
  done24h: number;
  failed24h: number;
}

export interface Live {
  /** Item totals for the Live strip; absent from an older engine. */
  summary?: LiveSummary;
  /** The saved build: its label is major.minor.build. */
  version?: { version: number; label: string } | null;
  live: Record<string, Record<string, number>>;
  /** Live: the items behind each step's counts (oldest first, capped). */
  items?: Record<string, Record<string, { items: LiveItem[]; more: number }>>;
  lines: Record<string, number>;
  stats: Record<string, { runs: number; avgMs: number; p90Ms: number; avgUsd: number; p90Usd: number }>;
  problems: Problem[];
  attention: { key: string; message?: string }[];
  /** Each saved trigger's last and next check. */
  triggers: Record<string, TriggerTimes>;
  /** The pipeline is started. */
  running: boolean;
  /** Night Shift, the pipeline's project or the pipeline itself is paused, so triggers don't check. */
  paused: boolean;
  /** What holds it: everything, its project, or the pipeline itself. */
  pausedBy?: "all" | "project" | "pipeline" | "focus" | null;
  /** Paused by an upgrade until it is marked reviewed (Mark reviewed resumes it). */
  pausedForReview?: boolean;
}

export interface Connector {
  id: string;
  name: string;
  type: string;
  enabled: boolean;
}
export interface Tool {
  name: string;
  access: "read" | "write";
  description: string;
  /** The tool input as a JSON Schema (the pages read it as components JsonSchema). */
  input: { [key: string]: unknown } | null;
}
export interface FunctionInfo {
  name: string;
  title: string;
  description?: string;
  step: string;
  outputs: string[];
  builtIn?: boolean;
}

export const ERROR = "error";
export const NEEDS_YOU = "needs you";

/** A step's outputs as the engine sees them (graph.ts `outputsOf`): its own, then error and needs you. */
export function outputsOf(s: Step): string[] {
  const own = new Set<string>();
  const add = (o?: string) => o && own.add(o);
  const rules = () => (s.rules ?? []).forEach((r) => add(r.then));
  const outs = () => (s.outputs ?? []).forEach(add);
  switch (s.kind) {
    case "decision":
      if (s.method === "rule") {
        rules();
        add(s.else);
      } else outs();
      break;
    case "build":
      add("done");
      outs();
      break;
    case "action":
      rules();
      outs();
      if (s.function === "mark-blocked") (add("blocked"), add("not blocked"));
      else add("done");
      break;
    case "monitor":
      rules();
      outs();
      break;
    case "ask":
      outs();
      break;
    case "join":
      add("done");
      add("incomplete");
      break;
    case "wait":
      add("done");
      break;
  }
  own.delete(ERROR);
  own.delete(NEEDS_YOU);
  return [...own, ERROR, NEEDS_YOU];
}

/** Ask me and Join can't be turned off (graph.ts `canDisable`). */
export const canDisable = (s: Step) => s.kind !== "ask" && s.kind !== "join";

/** A step's outputs without error and needs you (graph.ts `offOutputs`). A step that's turned off skips when it has exactly one. */
export const offOutputs = (s: Step) => outputsOf(s).filter((o) => o !== ERROR && o !== NEEDS_YOU);

/** A fresh id for a new step: the kind, numbered. */
export function freshId(p: Pipeline, base: string): string {
  const taken = new Set([...p.steps.map((s) => s.id), ...p.triggers.map((t) => t.id), ...subsOf(p).map((x) => x.id)]);
  for (let i = 1; ; i++) {
    const id = i === 1 ? base : `${base}-${i}`;
    if (!taken.has(id)) return id;
  }
}
