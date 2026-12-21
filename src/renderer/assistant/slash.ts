/**
 * The Assistant's slash commands, as plain data and pure functions (no React, no engine calls), so
 * the parsing can be tested by itself. None of these use AI; skills (which do) come from the
 * engine's `assistant.skills`.
 */

export interface SlashCommand {
  name: string;
  /** How it's typed, e.g. `/retry <work id>`. */
  usage: string;
  summary: string;
  /** More for `/help <name>`. */
  detail?: string;
  group: "Go to" | "Look" | "Do" | "Assistant";
}

/** The part of `pipeline.analysis-data` the check before /ai-analysis needs. */
export interface AnalysisData {
  since: number | null;
  items: { finished: number; test: number };
}

/** Whether there is anything to analyse: at least one item has finished on this version. No AI call otherwise. */
export function analysisReady(d: AnalysisData): { ok: true } | { ok: false; reason: string } {
  if (d.items.finished > 0) return { ok: true };
  const when = d.since ? ` (it changed on ${new Date(d.since).toLocaleDateString()})` : "";
  if (d.items.test > 0) return { ok: false, reason: `No real item has finished on this version of the pipeline yet${when}. ${d.items.test} test item(s) ran on it, but test items aren't analysed. Let some real items run, then try again.` };
  return { ok: false, reason: `No item has finished on this version of the pipeline yet${when}, so there is nothing to analyse. Let some items run, then try again.` };
}

export const COMMANDS: SlashCommand[] = [
  { name: "home", usage: "/home", summary: "Opens Home.", group: "Go to" },
  {
    name: "work",
    usage: "/work [filter]",
    summary: "Opens Work; with a filter, lists the matching items here.",
    detail: "No filter opens the Work page. A number opens that item. Otherwise the filter is a stage (running, failed, done…), \"active\", a pipeline's name, or several of those: /work failed invoices.",
    group: "Go to",
  },
  { name: "projects", usage: "/projects [name]", summary: "Opens Projects, or one project by name.", group: "Go to" },
  { name: "pipelines", usage: "/pipelines [name]", summary: "Opens Pipelines, or one pipeline by name.", group: "Go to" },
  { name: "spend", usage: "/spend", summary: "Opens Spend.", group: "Go to" },
  {
    name: "guide",
    usage: "/guide [topic]",
    summary: "Opens Help, the user guide; with a topic, at the section about it.",
    detail: "The topic is matched against the guide's headings: /guide triggers, /guide budgets, /guide slack. To ask a question about Night Shift instead, just type it: the AI reads the same guide.",
    group: "Go to",
  },
  { name: "settings", usage: "/settings [tab]", summary: "Opens Settings, or one of its tabs (connectors, providers, models, budgets, modules, app).", group: "Go to" },
  {
    name: "open",
    usage: "/open <name or work id>",
    summary: "Jumps to a project, pipeline, connector, work item or screen by name.",
    detail: "Searches projects, pipelines, connectors, work items (by number or title) and screens. One match opens; several are listed to pick from.",
    group: "Go to",
  },
  { name: "status", usage: "/status", summary: "What's active, what needs you, and any problems.", group: "Look" },
  { name: "needs", usage: "/needs", summary: "Lists the questions and approvals waiting for you.", group: "Look" },
  { name: "commands", usage: "/commands [filter]", summary: "Lists the engine commands /run can run.", group: "Look" },
  { name: "pause", usage: "/pause [pipeline]", summary: "Pauses everything, or one pipeline.", group: "Do" },
  { name: "resume", usage: "/resume [pipeline]", summary: "Lifts the pause, or one pipeline's pause.", group: "Do" },
  { name: "start", usage: "/start <pipeline>", summary: "Starts a pipeline: it watches its triggers and runs its items.", group: "Do" },
  { name: "stop", usage: "/stop <pipeline>", summary: "Stops a pipeline (and lifts its own pause): no new items, and items in it wait.", group: "Do" },
  { name: "check", usage: "/check <pipeline>", summary: "Checks a pipeline's intake for new work now.", group: "Do" },
  { name: "retry", usage: "/retry <work id> [step]", summary: "Runs a failed item's step again, or carries it on from a step you name with the pipeline as it is now.", group: "Do" },
  {
    name: "cancel",
    usage: "/cancel [work id]",
    summary: "Cancels a work item: undo it, or undo it and run it again.",
    detail: "Without an id it cancels the work item open in Work. It shows what will be undone and offers Cancel and undo (its pipeline won't take it in again, but another pipeline can), Cancel and run again (undo, then start it over as a new item in the same pipeline, as it is now; off while that pipeline is paused) or Keep it, with a line on what each does. Esc keeps it. Ctrl+Enter picks neither: both choices undo work, so you click one.",
    group: "Do",
  },
  {
    name: "run",
    usage: "/run <command> [json]",
    summary: "Runs any engine command. One that changes something asks you to confirm first.",
    detail: "The commands are the same ones as `ns call` on the command line; /commands lists them. Arguments are a JSON object, or name=value pairs: /run work.show id=12. Read commands run straight away; a command that changes something shows what will run and waits for Run it (or Ctrl+Enter).",
    group: "Do",
  },
  { name: "help", usage: "/help [name]", summary: "Lists the commands and skills, or explains one.", group: "Assistant" },
  { name: "skills", usage: "/skills", summary: "Shows the AI skills, yours included, and where your skills folder is.", group: "Assistant" },
  { name: "clear", usage: "/clear", summary: "Starts a new conversation (the AI forgets this one, which stays in History).", group: "Assistant" },
];

export type Parsed = { kind: "empty" } | { kind: "question"; text: string } | { kind: "slash"; name: string; rest: string };

/** Splits what was typed: a slash command with the rest of the line, or a question for the AI. */
export function parseInput(input: string): Parsed {
  const text = input.trim();
  if (!text) return { kind: "empty" };
  if (!text.startsWith("/")) return { kind: "question", text };
  const m = text.match(/^\/(\S*)\s*([\s\S]*)$/)!;
  return { kind: "slash", name: m[1]!.toLowerCase(), rest: m[2]!.trim() };
}

/** A value typed as `name=value`: JSON when it reads as JSON, else the text itself. */
function loose(v: string): unknown {
  const s = v.replace(/^(["'])(.*)\1$/, "$2");
  if (s !== v) return s;
  try {
    return JSON.parse(v);
  } catch {
    return v;
  }
}

/**
 * The rest of `/run`: a command name, then its arguments as a JSON object or `name=value` pairs
 * (values may be quoted).
 */
export function parseRun(rest: string): { cmd: string; args: Record<string, unknown> } | { error: string } {
  const m = rest.trim().match(/^(\S+)\s*([\s\S]*)$/);
  if (!m) return { error: "Which command? /run <command> [json]. /commands lists them." };
  const cmd = m[1]!;
  const tail = m[2]!.trim();
  if (!/^[a-z][\w.-]*$/i.test(cmd)) return { error: `"${cmd}" isn't a command name. /commands lists them.` };
  if (!tail) return { cmd, args: {} };
  if (tail.startsWith("{")) {
    try {
      const args = JSON.parse(tail) as unknown;
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new Error("not an object");
      return { cmd, args: args as Record<string, unknown> };
    } catch {
      return { error: "The arguments aren't a valid JSON object, e.g. {\"id\": 12}." };
    }
  }
  const args: Record<string, unknown> = {};
  const pairs = tail.match(/[\w.-]+=(?:"[^"]*"|'[^']*'|\S*)|\S+/g) ?? [];
  for (const p of pairs) {
    const eq = p.indexOf("=");
    if (eq <= 0) return { error: `Arguments are a JSON object or name=value pairs; "${p}" is neither.` };
    args[p.slice(0, eq)] = loose(p.slice(eq + 1));
  }
  return { cmd, args };
}

/** A work id as typed: `12` or `#12`. */
export function workId(text: string): number | null {
  const m = text.trim().match(/^#?(\d{1,9})$/);
  const n = m ? Number(m[1]) : 0;
  return n > 0 ? n : null;
}

/** What `/cancel [work id]` cancels: the id typed, else the work item open in Work. */
export function cancelTarget(rest: string, open: number | null): { id: number } | { error: string } {
  const t = rest.trim();
  const id = t ? workId(t) : open;
  return id ? { id } : { error: "Which work item? /cancel <work id>" };
}

/**
 * What `/research [work id] [words]` researches: the id typed first, else the work item open in
 * Work. `words` is what the owner added.
 */
export function researchTarget(rest: string, open: number | null): { id: number; words: string } | { error: string } {
  const t = rest.trim();
  const first = t.split(/\s+/)[0] ?? "";
  const typed = workId(first);
  if (typed) return { id: typed, words: t.slice(first.length).trim() };
  return open ? { id: open, words: t } : { error: "Which work item? /research <work id>" };
}

/** Why a work item in this stage can't be cancelled, or null when it can. */
export function cancelBlocked(stage: string): string | null {
  return stage === "done" || stage === "cancelled" ? `is already ${stage};there's nothing to cancel.` : null;
}

export const WORK_STAGES =["running", "needs_you", "done", "failed", "cancelled"];
const STAGE_WORDS: Record<string, string> = { "needs-you": "needs_you", needs: "needs_you", canceled: "cancelled", finished: "done" };

/** What `/work <filter>` asks for: a stage, "active", and the words left over (a pipeline's name). */
export function parseWorkFilter(rest: string): { stage?: string; active?: boolean; pipeline?: string } {
  const out: { stage?: string; active?: boolean; pipeline?: string } = {};
  const left: string[] = [];
  for (const word of rest.trim().split(/\s+/).filter(Boolean)) {
    const w = word.toLowerCase();
    const stage = WORK_STAGES.includes(w) ? w : STAGE_WORDS[w];
    if (stage && !out.stage) out.stage = stage;
    else if (w === "active" && !out.active) out.active = true;
    else left.push(word);
  }
  if (left.length) out.pipeline = left.join(" ");
  return out;
}

export interface Named {
  id: string;
  name: string;
}

/** Finds things by what was typed: an exact id or name wins, then a prefix, then any part. */
export function matchNamed<T extends Named>(items: T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const exact = items.filter((x) => x.id.toLowerCase() === q || x.name.toLowerCase() === q);
  if (exact.length) return exact;
  const prefix = items.filter((x) => x.id.toLowerCase().startsWith(q) || x.name.toLowerCase().startsWith(q));
  if (prefix.length) return prefix;
  const words = q.split(/\s+/);
  return items.filter((x) => words.every((w) => `${x.id} ${x.name}`.toLowerCase().includes(w)));
}

/** What `/analyze` is pointed at. */
export function analyzeTarget(rest: string): { kind: "overview" } | { kind: "spend" } | { kind: "work"; id: number } | { kind: "pipeline"; name: string } {
  const t = rest.trim().replace(/^(["'])(.*)\1$/, "$2").trim();
  if (!t) return { kind: "overview" };
  if (/^(spend|spending|cost|costs|usage)$/i.test(t)) return { kind: "spend" };
  const id = workId(t);
  if (id) return { kind: "work", id };
  return { kind: "pipeline", name: t };
}

export interface Suggestion {
  /** What Tab puts in the box. */
  text: string;
  label: string;
  summary: string;
  ai?: boolean;
}

/**
 * Completions for what's typed so far: slash names while the first word is being typed, engine
 * command names after `/run `. Nothing once the command has its arguments.
 */
export function suggest(input: string, names: { name: string; usage: string; summary: string; ai?: boolean }[], engine: { name: string; summary: string }[] = []): Suggestion[] {
  if (!input.startsWith("/")) return [];
  const run = input.match(/^\/run\s+(\S*)$/i);
  if (run) {
    const q = run[1]!.toLowerCase();
    const hits = [...engine.filter((c) => c.name.toLowerCase().startsWith(q)), ...engine.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q))];
    return hits.slice(0, 8).map((c) => ({ text: `/run ${c.name} `, label: c.name, summary: c.summary }));
  }
  if (/\s/.test(input)) return [];
  const q = input.slice(1).toLowerCase();
  const hits = [...names.filter((c) => c.name.startsWith(q)), ...names.filter((c) => !c.name.startsWith(q) && c.name.includes(q))];
  return hits.slice(0, 8).map((c) => ({ text: `/${c.name}${/[<[]/.test(c.usage) ? " " : ""}`, label: c.usage, summary: c.summary, ...(c.ai ? { ai: true } : {}) }));
}
