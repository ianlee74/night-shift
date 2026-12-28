import { createHash } from "node:crypto";
import { z } from "zod";
import { JOBS } from "../shared/plan.js";

/**
 * Pipelines as graphs. A pipeline is triggers, steps and edges: each step does one thing and has
 * named outputs, and each edge joins an output to the next step. See docs/PIPELINE-GRAPHS.md.
 */

export const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "lowercase letters, digits and dashes");
/** Field names: letters, digits and underscores, so rules can read them (`pr_state`, `severity`). */
export const fieldName = z.string().regex(/^[a-z_][a-z0-9_]{0,62}$/, "lowercase letters, digits and underscores, starting with a letter");
/** Output names: short words people read on the canvas ("bug", "visit limit exceeded"). */
export const outputName = z
  .string()
  .min(1)
  .max(40)
  .regex(/^[^.{}]+$/, "no dots or braces")
  .refine((s) => s === s.trim(), "no spaces at the ends");

/** Outputs every step has. Unwired, both go to Needs you. */
export const ERROR = "error";
export const NEEDS_YOU = "needs you";
export const BUILT_IN_OUTPUTS = [ERROR, NEEDS_YOU] as const;

export const STEP_KINDS = ["decision", "build", "action", "monitor", "ask", "join", "wait"] as const;
export type StepKind = (typeof STEP_KINDS)[number];

/** A declared field's type. `{enum}` lists the values it can hold. */
export const FieldType = z.union([z.enum(["text", "number", "boolean", "url", "list", "object", "any", "questions"]), z.object({ enum: z.array(z.string().min(1)).min(1) })]);
export type FieldType = z.infer<typeof FieldType>;
export const Fields = z.record(fieldName, FieldType);
export type Fields = z.infer<typeof Fields>;

/**
 * Fields every item has, made by its trigger. `data` is what the source gave (a Slack message's
 * channel and thread, an issue's labels); `source` is the trigger's id.
 */
export const ITEM_FIELDS: Fields = {
  id: "number",
  title: "text",
  body: "text",
  url: "url",
  ref: "text",
  data: "object",
  source: "text",
  connector: "text",
  pipeline: "text",
  /** Your note when you answered an Ask me (rework instructions). */
  feedback: "text",
  /** Why a step failed, on the way out of its error output. */
  error: "text",
  /** The name of the step that failed. */
  error_step: "text",
  /** What became of the other branches into its Join when it failed; empty when there were none. */
  error_branches: "text",
  /** The login the connection is signed in as; filled in when a step runs, not stored. */
  me: "text",
};

/** The owner's own note on a trigger or step. No default, and not part of the graph: it is only for people. */
const CustomizationNote = z.string().max(2000).optional().describe("The owner's note on how this was customized from the original sample, to double-check at an upgrade. Shown by an icon on the canvas and in the upgrade review; it changes nothing that runs. Don't write one on a new step or trigger unless asked; keep one that is there as it is.");

const Pos = { x: z.number().optional(), y: z.number().optional() };

export const Rule = z.object({
  if: z.string().min(1).describe("The rule, e.g. severity in ['high', 'critical']."),
  then: outputName.describe("The output taken when it holds."),
});
export type Rule = z.infer<typeof Rule>;

/** The jobs an AI step or trigger can be done as: every one in Settings → AI. */
const ModelClass = z.enum(JOBS.map((j) => j.task) as [string, ...string[]]);

export const Grant = z.object({
  connector: id.describe("A connection the AI may read."),
  access: z.literal("read").default("read"),
});

const Command = z.object({ command: z.string().min(1), args: z.array(z.string()).default([]) });

export const Step = z
  .object({
    id: id.describe("Short id edges and visits() use."),
    name: z.string().min(1).max(60).describe("The name on the canvas."),
    kind: z.enum(STEP_KINDS),
    description: z.string().max(500).optional().describe("What the step does, in a sentence; shown when you hover over it on the canvas. Left out: AI writes one after the save."),
    customizationNote: CustomizationNote,

    // ── decision (shown as Decide) ──
    method: z.enum(["ai", "decider", "rule", "code"]).optional().describe("Decide: how it decides. ai: an LLM answers a prompt; decider: an AI decision maker (a classifier such as Jev) picks an output; rule; code."),
    /** AI Decide steps and builds: the prompt (decision makers: the question). `{{field}}` fills in fields. */
    prompt: z.string().max(40_000).optional(),
    /** Rule Decide steps, monitors and actions: the first rule that holds picks the output. */
    rules: z.array(Rule).default([]),
    /** Rule Decide steps: the output when no rule holds. */
    else: outputName.optional(),
    /** Code Decide steps: a function from an installed module, or a script file run sandboxed. */
    code: z
      .object({
        module: z.string().min(1).optional().describe("module/function"),
        script: z.string().min(1).optional().describe("A .mjs file; it reads {fields} on stdin and prints {output, fields}."),
        timeoutSec: z.number().int().min(1).max(600).default(30),
      })
      .optional(),
    /** Named outputs: AI and code Decide steps choose from them; Ask me offers them as choices; builds may add more. */
    outputs: z.array(outputName).default([]),
    /** Fields this step writes, with their types. AI steps get them as their answer's shape. */
    writes: Fields.default({}),
    /** Code steps: the fields given to the code. */
    reads: z.array(fieldName).default([]),
    modelClass: ModelClass.optional().describe("AI steps: the job (Settings → AI) whose models, with their fallbacks, do the step. Left out: build for AI Work, understand for AI Decide (with grants, build when no account of understand can do agent runs), decide for an AI Decision Maker (only it may use decide)."),
    model: z.string().min(1).default("auto").describe("A model to try before the class's: provider or provider/model. auto: none."),
    modelOnly: z.boolean().optional().describe("Use only `model`, never the class's."),
    /** Connections the AI may read while it works (read only: only actions write). */
    grants: z.array(Grant).default([]),

    // ── build ──
    mode: z.enum(["text", "agent"]).optional().describe("AI Work: one AI answer, or an agent run in a workspace."),
    workspace: z
      .union([
        z.object({ type: z.literal("folder") }),
        z.object({ type: z.literal("git"), connector: id.describe("The code connection (GitHub or Azure DevOps) whose repo is checked out."), repo: z.string().optional(), branchPrefix: z.string().optional().describe("Branch names start with this. Default: the project's, else night-shift/."),
          branch: z
            .string()
            .regex(/^[A-Za-z0-9_./{}-]{1,200}$/, "letters, digits, / . - _ and {{fields}}")
            .optional()
            .describe("A branch other items share, e.g. sdlc/issue-{{data.number}}: the worktree starts from it when the remote has it. Fields must hold numbers or plain words. One item works on it at a time."),
        }),
        z.object({ type: z.literal("repo"), connector: id.describe("The code connection (GitHub or Azure DevOps) whose repo's local checkout is read."), repo: z.string().optional() }).describe("Read only: works in the project's own checkout of the repo, with no worktree; writes only in a scratch folder of its own, outside the repo."),
      ])
      .optional(),
    tools: z.array(z.string()).optional().describe("AI Work agents: the tools it may use."),
    skills: z
      .array(z.string().min(1))
      .optional()
      .describe("AI Work agents: plugin skills it may use, from Settings → Plugins: plugin@marketplace:skill, plugin@marketplace (all its skills), or all."),
    /** Agent builds: the step whose session a rework continues (defaults to this step). */

    // ── action / monitor ──
    /** Built-in or module function: reply-to-source, react-to-source, git-push, mark-blocked, project-log, work-status, or "module/function". */
    function: z.string().min(1).optional(),
    connector: id.optional(),
    tool: z.string().min(1).optional(),
    input: z.unknown().optional(),
    /** Fields saved from the result, by path: `{ link: "url", number: "number" }`. */
    save: z.record(fieldName, z.string()).default({}),
    /** Module functions: their own settings. */
    config: z.unknown().optional(),
    /** Monitors: seconds between checks. */
    everySec: z.number().int().min(10).default(600),

    // ── ask me ──
    question: z.string().max(4000).optional(),
    checklist: z.array(z.string()).default([]),
    preview: Command.optional(),
    /** Ask me: a build step whose session you can chat with or open. */
    session: id.optional(),
    questions: fieldName.optional().describe("Ask me: a field of type questions (written by an AI step) whose questions show as option buttons."),
    onSource: z
      .boolean()
      .optional()
      .describe("Ask me: also ask in a comment on the item's source (GitHub issues). It can be answered there, by anyone who can write to the repo, or in Needs you; an answer given in Needs you is posted there too."),
    goOn: z.string().min(1).optional().describe("Ask me: the output taken by itself, after a 5 second countdown, once every question is answered."),

    // ── join / wait ──
    join: z.enum(["active", "all"]).default("active").describe("active: wait for the branches still running. all: every incoming line must arrive."),
    /** No default, so saved pipelines (and graphHash) don't change: left out means stop. */
    onFailure: z
      .enum(["stop", "continue"])
      .optional()
      .describe("Join: when a branch on its way here fails. stop (the default): the other branches stop too, and the failed step's error output is followed once. continue: the others finish, and the Join goes on with what arrives."),
    waitSec: z.number().int().min(1).optional(),
    until: z.string().optional().describe("Wait: a time, or a {{field}} holding one."),

    // ── every step ──
    disabled: z.boolean().optional().describe("Turned off: items skip this step (one output of its own) or wait in Needs you for you to pick an output."),
    pauseBefore: z.boolean().default(false).describe("Items stop before this step until you release them."),
    retries: z.array(z.number().int().min(0)).optional().describe("Seconds before each retry; the pipeline's when left out."),
    preset: z.object({ id, hash: z.string() }).optional(),
    ...Pos,
  })
  .strict();
export type Step = z.infer<typeof Step>;

export const Repeat = z.object({
  mode: z.enum(["cooldown", "needs-you"]).default("cooldown"),
  cooldownMin: z.number().int().min(1).default(60),
});

export const Trigger = z
  .object({
    id: id,
    name: z.string().max(60).optional(),
    description: z.string().max(500).optional().describe("What the trigger watches for and why, in a sentence or two; shown when you hover over it on the canvas."),
    customizationNote: CustomizationNote,
    kind: z.enum(["connector", "schedule", "ai"]),
    connector: id.optional(),
    /** AI triggers: the prompt, the model and the most items one firing makes. */
    prompt: z.string().max(40_000).optional().describe("AI triggers: what to make each time. {{date}}, {{day}} and {{time}} fill in when it runs."),
    modelClass: ModelClass.optional().describe("AI triggers: as on a step. Left out: build."),
    model: z.string().min(1).optional().describe("AI triggers: as on a step."),
    modelOnly: z.boolean().optional().describe("AI triggers: as on a step."),
    perRun: z.number().int().min(1).max(50).optional().describe("AI triggers: the most items one firing makes. Left out: 5."),
    /** Connector triggers: what to watch, in the connector's own shape. */
    query: z.unknown().optional(),
    intervalSec: z.number().int().min(5).default(300).describe("Connection triggers: seconds between checks (at least 5; default 300)."),
    changedItems: z.enum(["ignore", "new", "append"]).optional(),
    /**
     * Connections whose intake returns every match (GitHub, Azure DevOps): what happens when an item
     * this trigger took leaves its search and later comes back. "new" (the default there) runs it
     * again as a new item.
     */
    whenBack: z
      .enum(["new", "ignore"])
      .optional()
      .describe("GitHub and Azure DevOps: an item it took that leaves its search and comes back. new (the default): run it again as a new item; ignore."),
    /** On a rerun (it came back, or Run again), hide what the last item posted on the source item first. */
    hidePrevious: z.boolean().optional().describe("GitHub: when an item runs again, first hide the comments the last run posted on it (minimized as outdated)."),
    /**
     * GitHub: what to do with an item by someone who can't write to its repo and wasn't vouched for by
     * a trusted person's label. Left out: skip on a public repo, take on a private one.
     */
    untrusted: z
      .enum(["skip", "ask", "take"])
      .optional()
      .describe("GitHub: an item by someone who can't write to the repo, with no label from someone who can. skip: leave it, and take it later if a trusted person labels it. ask: take it but hold it until you say Take it. take: take it. Left out: skip on a public repo, take on a private one."),
    /** Schedules: every N seconds, or at these times ("08:00") on these days. */
    everySec: z.number().int().min(60).optional().describe("Schedules: run every this many seconds (at least 60). Wins over at."),
    at: z.array(z.string().regex(/^\d{2}:\d{2}$/)).default([]).describe("Schedules: times of day (HH:MM, local time) to run."),
    days: z.array(z.enum(["mon", "tue", "wed", "thu", "fri", "sat", "sun"])).default([]).describe("Schedules with at: weekdays to run on; empty means every day."),
    /** Optional with no default, so parsed triggers (and graphHash) don't change. */
    monthDays: z
      .array(z.union([z.number().int().min(1).max(31), z.literal("last")]))
      .optional()
      .describe("Schedules with at: days of the month to run on (1-31, or last for the month's last day); empty means any day. A day a month doesn't have is skipped."),
    months: z
      .array(z.enum(["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]))
      .optional()
      .describe("Schedules with at: months to run in; empty means every month."),
    /** Schedules: the read tool to call, where the list is in its result, and what makes one item. */
    tool: z.string().min(1).optional(),
    input: z.unknown().optional(),
    items: z.string().default("").describe("Path to the list in the result; empty when the result is the list."),
    filter: z.string().optional().describe("Rule each result must pass, e.g. age(created_at) > days(3)."),
    key: z.string().optional().describe("Template that names one thing, e.g. {{number}}. One open item per key."),
    title: z.string().optional().describe("Template for the item's title."),
    save: z.record(fieldName, z.string()).default({}),
    repeat: Repeat.default({ mode: "cooldown", cooldownMin: 60 }),
    /** Fields the trigger makes beyond the built-in ones. */
    writes: Fields.default({}),
    ...Pos,
  })
  .strict();
export type Trigger = z.infer<typeof Trigger>;
/** True for the kinds that run on a clock: a schedule, and an AI trigger. */
export const scheduled = (t: Pick<Trigger, "kind">) => t.kind === "schedule" || t.kind === "ai";

export const Edge = z
  .object({
    from: id.describe("A trigger or step id."),
    output: outputName.optional().describe("The step's output; leave out for triggers and single-output steps."),
    to: id,
  })
  .strict();
export type Edge = z.infer<typeof Edge>;

/**
 * A sub-pipeline: a named marker that lines can go to instead of being drawn across the canvas.
 * Lines out of it (`from` its id) lead to the step(s) it starts at; a line into it (`to` its id)
 * shows as a tag on the output. When items run it is a hidden line: see `flattenSubpipelines`.
 */
export const Subpipeline = z
  .object({
    id,
    name: outputName.describe("The marker's name, shown on its entry and on every output that goes to it."),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, "a color like #ff8a7a")
      .optional()
      .describe("Its color on the canvas (marker, frame and tags), as #rrggbb. Left out: one from the suggested colors."),
    when: z
      .literal("cancelled")
      .optional()
      .describe("cancelled: a When cancelled path. Nothing leads into it; when you cancel an item, after its undo, the action steps it leads to run one after another (e.g. take off a lock label, unassign)."),
    ...Pos,
  })
  .strict();
export type Subpipeline = z.infer<typeof Subpipeline>;

/** Something a pipeline needs to find set up on its code host: a label, or an issue (work item) type. */
export const Requirement = z
  .object({
    connector: id.describe("The code connection (GitHub or Azure DevOps) it must exist on."),
    label: z.string().min(1).max(50).optional().describe("A label (Azure DevOps: tag) the pipeline needs, e.g. ready-for-build. Give this or issueType."),
    issueType: z.string().min(1).max(50).optional().describe("An issue type (Azure DevOps: work item type) the pipeline needs, e.g. Bug. Give this or label."),
    repo: z.string().min(1).optional().describe("The repo it must exist on, e.g. owner/name. Left out: the connection's project repos."),
    color: z
      .string()
      .regex(/^[0-9a-fA-F]{6}$/, "six hex digits, no #")
      .optional()
      .describe("A label's color as six hex digits, no #, e.g. 0e8a16. Used when Setup creates the label."),
    description: z.string().max(100).optional().describe("A label's description, up to 100 characters. Used when Setup creates the label."),
  })
  .strict()
  .refine((r) => (r.label !== undefined) !== (r.issueType !== undefined), "give exactly one of label and issueType");
export type Requirement = z.infer<typeof Requirement>;

export const PipelineConfig = z
  .object({
    id,
    name: z.string().min(1).max(80),
    description: z.string().max(1000).optional(),
    project: id.optional().describe("The project it belongs to. Every pipeline has one; left out of a file, the import says which (ns pipeline import --project)."),
    /** On: triggers are watched and items run. New and imported pipelines arrive stopped. */
    running: z.boolean().default(false),
    unreviewed: z
      .literal(true)
      .optional()
      .describe("Added from a sample or copied, and nobody has marked it reviewed yet: Pipelines and its canvas say Not reviewed until Mark reviewed. It can't be started until it is marked reviewed (one already running keeps running)."),
    origin: z
      .object({
        sample: z.string().min(1).describe("The sample's id."),
        version: z.number().int().min(1).describe("The sample's version when this was added or last upgraded."),
        answers: z.record(z.string(), z.string()).default({}).describe("The setup answers, trimmed; empty ones left out."),
        connectors: z.record(z.string(), z.string()).optional().describe("The sample's own connection ids, mapped to the ids made here."),
      })
      .strict()
      .optional()
      .describe("The sample it was added from, the sample's version then, and the answers given in setup. Set by Night Shift: Pipelines shows Update available when a newer version ships."),
    maxItems: z.number().int().min(1).optional().describe("Most items worked on at once; more wait their turn. Items waiting on you don't count. Left out: no limit."),
    triggers: z.array(Trigger).default([]),
    steps: z.array(Step).default([]),
    edges: z.array(Edge).default([]),
    subpipelines: z.array(Subpipeline).optional().describe("Named markers: a line to one runs on to the step(s) it leads to, without being drawn."),
    retries: z.array(z.number().int().min(0)).default([60, 600]),
    requirements: z.array(Requirement).optional().describe("What the pipeline needs set up on its code host (labels, issue types), beyond what Night Shift works out from its searches and steps. Setup… checks them."),
  })
  .strict();
export type PipelineConfig = z.infer<typeof PipelineConfig>;

/** A saved, configured step in the library. Placing one copies it. */
export const PresetConfig = z.object({
  id,
  name: z.string().min(1).max(80),
  description: z.string().max(500).optional(),
  step: Step.omit({ id: true, x: true, y: true, preset: true, disabled: true, customizationNote: true }),
});
export type PresetConfig = z.infer<typeof PresetConfig>;

/** The outputs a step has, built-in ones last. */
export function outputsOf(s: Step): string[] {
  const own = new Set<string>();
  const add = (o?: string) => o && own.add(o);
  switch (s.kind) {
    case "decision":
      if (s.method === "rule") {
        s.rules.forEach((r) => add(r.then));
        add(s.else);
      } else s.outputs.forEach(add);
      break;
    case "build":
      add("done");
      s.outputs.forEach(add);
      break;
    case "action":
      s.rules.forEach((r) => add(r.then));
      s.outputs.forEach(add);
      if (s.function === "mark-blocked") (add("blocked"), add("not blocked"));
      else add("done");
      break;
    case "monitor":
      s.rules.forEach((r) => add(r.then));
      s.outputs.forEach(add);
      break;
    case "ask":
      s.outputs.forEach(add);
      break;
    case "join":
      add("done");
      add("incomplete");
      break;
    case "wait":
      add("done");
      break;
  }
  for (const b of BUILT_IN_OUTPUTS) own.delete(b);
  return [...own, ...BUILT_IN_OUTPUTS];
}

/** Ask me and Join can't be turned off. */
export const canDisable = (s: Step) => s.kind !== "ask" && s.kind !== "join";

/** A step's outputs without the built-in ones. A step that's turned off skips when it has exactly one. */
export const offOutputs = (s: Step) => outputsOf(s).filter((o) => !(BUILT_IN_OUTPUTS as readonly string[]).includes(o));

/** A stable hash of a step's settings (presets: "has it changed since it was copied?"). */
export function stepHash(s: Omit<Step, "id" | "x" | "y" | "preset">): string {
  const { id: _i, x: _x, y: _y, preset: _p, disabled: _d, description: _desc, customizationNote: _n, ...rest } = s as Step;
  return createHash("sha256").update(stableJson(rest)).digest("hex").slice(0, 12);
}

export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stableJson((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

/** The graph part of a pipeline (what a run is pinned to). Positions and running don't count. */
export function graphOf(p: PipelineConfig) {
  const strip = <T extends { x?: number; y?: number }>(o: T) => {
    const { x: _x, y: _y, ...rest } = o;
    return rest;
  };
  // Descriptions and customization notes are for people: they don't change what runs, so they aren't part of the graph.
  const stripStep = (s: Step) => {
    const { description: _d, customizationNote: _n, ...rest } = strip(s);
    return rest;
  };
  // Sub-pipelines are hidden lines: the graph that runs has the plain lines they stand for.
  const stripTrigger = (t: Trigger) => {
    const { description: _d, customizationNote: _n, ...rest } = strip(t);
    return rest;
  };
  return { triggers: p.triggers.map(stripTrigger), steps: p.steps.map(stripStep), edges: flattenSubpipelines(p).edges, retries: p.retries };
}
export type Graph = ReturnType<typeof graphOf>;
export const graphHash = (p: PipelineConfig) => createHash("sha256").update(stableJson(graphOf(p))).digest("hex").slice(0, 16);

/** Everything saved about a pipeline except whether it is running: a change to it is a new build. */
export const contentHash = (p: PipelineConfig) => createHash("sha256").update(stableJson({ ...p, running: undefined })).digest("hex").slice(0, 16);

/** A version's label: major.minor.build, e.g. 1.2.17. */
export const versionLabel = (v: { major: number; minor: number; version: number }) => `${v.major}.${v.minor}.${v.version}`;

/** A version argument: a build number (`17`) or a label (`1.2.17`). */
export function parseVersion(x: unknown): { version: number; major?: number; minor?: number } | undefined {
  if (typeof x === "number") return Number.isInteger(x) && x > 0 ? { version: x } : undefined;
  if (typeof x !== "string") return undefined;
  const s = x.trim().replace(/^v/i, "");
  let m = /^(\d+)$/.exec(s);
  if (m) return Number(m[1]) > 0 ? { version: Number(m[1]) } : undefined;
  m = /^(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (m && Number(m[3]) > 0) return { major: Number(m[1]), minor: Number(m[2]), version: Number(m[3]) };
  return undefined;
}

/** Where an output goes: the edges leaving it. */
export function targets(g: { edges: Edge[] }, from: string, output?: string): string[] {
  return g.edges.filter((e) => e.from === from && (e.output ?? "") === (output ?? "")).map((e) => e.to);
}

/**
 * The pipeline as it runs: every line into a sub-pipeline replaced by lines straight to the step(s)
 * the sub-pipeline leads to, and the sub-pipelines themselves left out. A sub-pipeline nothing goes
 * to adds no lines, so its steps never run. A pipeline without sub-pipelines comes back unchanged.
 */
export function flattenSubpipelines<T extends { edges: Edge[]; subpipelines?: Subpipeline[] }>(p: T): T {
  const subs = new Set((p.subpipelines ?? []).map((x) => x.id));
  if (!subs.size) return p;
  const leadsTo = (sub: string, seen: Set<string>): string[] =>
    p.edges
      .filter((e) => e.from === sub)
      .flatMap((e) => (!subs.has(e.to) ? [e.to] : seen.has(e.to) ? [] : leadsTo(e.to, new Set([...seen, e.to]))));
  const edges: Edge[] = [];
  const have = new Set<string>();
  for (const e of p.edges) {
    if (subs.has(e.from)) continue;
    for (const to of subs.has(e.to) ? leadsTo(e.to, new Set([e.to])) : [e.to]) {
      const k = `${e.from}:${e.output ?? ""}->${to}`;
      if (have.has(k)) continue;
      have.add(k);
      edges.push({ ...e, to });
    }
  }
  const { subpipelines: _s, ...rest } = p;
  return { ...rest, edges } as T;
}
