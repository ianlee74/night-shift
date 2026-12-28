/**
 * Settings → AI: the jobs (task kinds) by their names on screen, and the Plan view's short version of
 * the job chains. Plan is a reading of the chains, not a setting of its own: each edit it offers is
 * an edit to one or more chains.
 */

/** One step of a job's chain (as `models.routing` returns it). */
export interface Step {
  provider: string;
  model?: string;
  maxDailyUsd?: number;
  switchBack?: boolean;
}

export interface Job {
  task: string;
  label: string;
  help: string;
  /** No built-in step uses it yet (listed under "more kinds of work"). */
  unused?: boolean;
  /** Never uses Most work's chain: with none of its own, nothing does it. */
  optIn?: boolean;
}

/** The jobs in the order Settings → AI shows them. */
export const JOBS: Job[] = [
  { task: "default", label: "Most work", help: "The Assistant, the pipeline designer, and every job set to Same as most work." },
  { task: "build", label: "Building", help: "AI Work steps and AI triggers, and AI Decide steps that read connections when no model for Reading new items can run as an agent. Agent runs only offer models that can run as an agent." },
  { task: "understand", label: "Reading new items", help: "AI Decide steps (method AI) and module functions' questions." },
  { task: "decide", label: "Decisions", help: "Yes/no and pick-one questions: AI Decision Maker steps and module functions." },
  { task: "summarize", label: "Summaries", help: "Summaries, such as handing a session over to another account." },
  { task: "advisor", label: "Advisor", help: "The most capable model, which AI runs ask for advice to confirm an approach or solve what they can't. Not set: runs have no advisor.", optIn: true },
  { task: "image", label: "Images", help: "Steps whose Model class is Images, and the make image tool agent runs get when a model here generates pictures." },
  { task: "quick", label: "Quick answers", help: "Small structured answers, such as writing step descriptions." },
  { task: "deliver", label: "Delivering", help: "No built-in step uses it yet.", unused: true },
  { task: "monitor", label: "Monitoring", help: "No built-in step uses it yet.", unused: true },
];

/** What the class of a step's own AI calls is read from. */
type Classed = { kind: string; method?: string; mode?: string; grants?: unknown[] };

/** A step whose AI calls follow its Model class: AI Work, AI Decide and AI Decision Maker (a module function's don't). */
export const classed = (s: Classed): boolean => s.kind === "build" || (s.kind === "decision" && (s.method === "ai" || s.method === "decider" || s.method === undefined));

/**
 * The job a step is done as when it has no Model class of its own. An AI Decide step that reads
 * connections is an agent run: `runs` says whether a job's chain has an account for those.
 */
export const defaultClass = (s: Classed, runs: (task: string) => boolean = () => true): string =>
  s.kind !== "decision" ? "build" : s.method === "decider" ? "decide" : s.grants?.length && !runs("understand") ? "build" : "understand";

/**
 * Whether a step or trigger may have this class. Decisions is only for AI Decision Maker steps: its
 * models are often classifiers, which need the question put the way that step puts it.
 */
export const classFits = (task: string, s: Classed): boolean => task !== "decide" || (s.kind === "decision" && s.method === "decider");

/** Whether a chain has a model that can do the step (`fits`, from its tags). Unknown (a list not read yet, a model no list has) counts as yes. */
export function chainDoes(chain: Pick<Step, "provider" | "model">[], models: Record<string, { models: { id: string; capabilities: string[] }[] }> | null | undefined, fits: (caps: string[]) => boolean): boolean {
  return chain.some((c) => {
    const listed = models?.[c.provider]?.models;
    if (!listed?.length) return true;
    if (!c.model) return listed.some((m) => fits(m.capabilities));
    const m = listed.find((x) => x.id === c.model);
    return !m || fits(m.capabilities);
  });
}

export const jobLabel = (task: string) => JOBS.find((j) => j.task === task)?.label ?? task;

export interface PlanJob {
  task: string;
  /** It has its own chain (else it uses Most work's). */
  own: boolean;
  off: boolean;
  first: Step | null;
  /** Its later steps are just the plan's fallback (or none), so the sentence describes it fully. */
  fits: boolean;
  /** Steps the sentence doesn't show (when it doesn't fit). */
  more: number;
}

export interface Plan {
  /** Most work's first step. */
  primary: Step | null;
  /** Most work's second step: the stand-in the sentence names. */
  fallback: Step | null;
  /** Most work has more steps than the sentence shows. */
  defaultFits: boolean;
  jobs: PlanJob[];
}

const sameFallback = (s: Step, f: Step) => s.provider === f.provider && s.maxDailyUsd === f.maxDailyUsd && (s.switchBack ?? true) === (f.switchBack ?? true);

/** The Plan view's reading of the chains (`routing`: what's saved; `chains`: what each job uses). */
export function planOf(routing: Record<string, Step[]>, chains: Record<string, Step[]>): Plan {
  const def = chains.default ?? [];
  const fallback = def[1] ?? null;
  const fits = (rest: Step[]) => rest.length === 0 || (!!fallback && rest.length === 1 && sameFallback(rest[0]!, fallback));
  const jobs = JOBS.filter((j) => j.task !== "default").map((j): PlanJob => {
    const saved = routing[j.task];
    const off = !!saved && saved.length === 0;
    const chain = chains[j.task] ?? [];
    const rest = chain.slice(1);
    const ok = off || !saved || fits(rest);
    return { task: j.task, own: !!saved && saved.length > 0, off, first: chain[0] ?? null, fits: ok, more: ok ? 0 : rest.length };
  });
  return { primary: def[0] ?? null, fallback, defaultFits: def.length <= 2, jobs };
}

/**
 * A job's chain with a new first step (Plan's dropdowns). A job that used Most work's chain gets its
 * own, keeping Most work's later steps. `null`: back to Same as most work; `"off"`: turned off.
 */
export function withFirst(task: string, first: Step | null | "off", routing: Record<string, Step[]>, chains: Record<string, Step[]>): Step[] | null | "off" {
  if (first === null || first === "off") return first;
  // An opt-in job (the advisor) never takes Most work's fallbacks.
  const rest = (task !== "default" && routing[task]?.length ? chains[task]! : JOBS.find((j) => j.task === task)?.optIn ? [] : (chains.default ?? [])).slice(1);
  return [{ provider: first.provider, ...(first.model ? { model: first.model } : {}) }, ...rest.filter((s) => !(s.provider === first.provider && (s.model ?? "") === (first.model ?? "")))];
}

/**
 * Plan's fallback clause edited: every saved chain's later steps on the fallback's account take the
 * new daily cap and switch-back. Returns the chains that change, by task.
 */
export function withFallback(patch: { maxDailyUsd?: number | null; switchBack?: boolean }, routing: Record<string, Step[]>, plan: Plan): Record<string, Step[]> {
  const out: Record<string, Step[]> = {};
  const to = plan.fallback?.provider;
  if (!to) return out;
  for (const [task, chain] of Object.entries(routing)) {
    if (!chain.length || !chain.slice(1).some((s) => s.provider === to)) continue;
    out[task] = chain.map((s, i) => {
      if (i === 0 || s.provider !== to) return s;
      const n: Step = { ...s };
      if (patch.maxDailyUsd !== undefined) {
        if (patch.maxDailyUsd === null) delete n.maxDailyUsd;
        else n.maxDailyUsd = patch.maxDailyUsd;
      }
      if (patch.switchBack !== undefined) {
        if (patch.switchBack) delete n.switchBack;
        else n.switchBack = false;
      }
      return n;
    });
  }
  return out;
}
