/** Shapes the Work section reads from the engine (`work.list`, `work.show`, `needs.list`), and small helpers on them. */

export interface WorkItem {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  type: string | null;
  target: string | null;
  reason: string | null;
  running: boolean;
  updatedAt: number;
  createdAt: number;
  stageSince: number;
}

/** A pipeline or worker as its list command returns it (only what this section reads). */
export interface PipelineLite {
  id: string;
  name: string;
  automation?: boolean;
  project?: string;
}
export interface WorkerLite {
  id: string;
  name: string;
  role?: string;
  automation?: boolean;
  enabled?: boolean;
}

export interface Action {
  id: number;
  idx: number;
  connector: string;
  tool: string;
  summary: string;
  input: unknown;
  link: string | null;
  status: string;
}

/** A question or approval waiting for the owner (or one already resolved). */
export interface Need {
  id: number;
  work_id: number;
  stage: string;
  worker: string;
  question: string;
  choices: string[] | Record<string, string> | null;
  status: string;
  created_at: number;
  resolved_at?: number | null;
  answer?: unknown;
  workTitle?: string;
  pipeline?: string;
  actions: Action[];
}

export interface Link {
  connector: string;
  ref: string;
  url?: string;
  title?: string;
  role?: string;
  created?: boolean;
  undo?: unknown;
  undone?: boolean;
}

export interface VerifyCheck {
  reason: string;
  checklist: string[];
  preview: string | null;
  previewRunning: boolean;
  dir: string | null;
  session: string | null;
  held: boolean;
  /** A reply to your chat message is coming. */
  chatting?: boolean;
}

export interface AiCall {
  id: number;
  at: number;
  provider: string;
  model: string | null;
  task: string | null;
  reason: string | null;
  worker?: string | null;
  stage?: string | null;
  session_id?: string | null;
  cost_usd: number | null;
  cost_source: string | null;
  duration_ms: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read?: number | null;
  cache_write?: number | null;
  ok: number;
  error: string | null;
}

/** What `work.show` returns. */
export interface Detail {
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  description: string;
  type: string | null;
  target: string | null;
  origin?: { connector: string; ref: string; url?: string };
  links: Link[];
  reason: string | null;
  outcome: string | null;
  attempts: number;
  notBefore: number | null;
  running: boolean;
  verifyCheck: VerifyCheck | null;
  workers: Record<string, string | null>;
  timeline: { at: number; kind: string; text: string; data?: unknown }[];
  needs: Need[];
  stages: {
    stage: string;
    entered_at: number;
    left_at: number | null;
    waiting_on_you: number;
  }[];
  ai: AiCall[];
}

export interface Step {
  type: string;
  text?: string;
}

export const FINAL = ["done", "failed", "cancelled"];

/** Over a day waiting is red; anything waiting is at least amber. */
export const RED_MS = 24 * 3600_000;
export const waitColor = (since: number, now: number) => (now - since > RED_MS ? "red" : "amber");

export const callTokens = (c: AiCall) => (c.input_tokens ?? 0) + (c.output_tokens ?? 0) + (c.cache_read ?? 0) + (c.cache_write ?? 0);

/** Which of the item's workers acts in a stage. */
const STAGE_ROLE: Record<string, string> = {
  intake: "triage",
  triaging: "triage",
  ready: "builder",
  waiting: "builder",
  building: "builder",
  verifying: "builder",
  delivering: "outlet",
  monitoring: "monitor",
};
export const stageWorker = (w: Pick<Detail, "stage" | "workers">) => w.workers[STAGE_ROLE[w.stage] ?? ""] ?? null;

export interface Hold {
  text: string;
  /** Start now gets it past this. */
  startable: boolean;
}

/**
 * Why an item that could run isn't running: the global pause, a stopped pipeline, or a worker set
 * to Manual or turned off. Null when nothing is holding it (or it's running, waiting on you, or over).
 */
export function holdReason(w: Detail, paused: boolean, pipeline: PipelineLite | undefined, workers: WorkerLite[], projectPaused?: string | null): Hold | null {
  if (w.running || FINAL.includes(w.stage) || w.stage === "needs_you" || w.stage === "verifying") return null;
  const id = stageWorker(w);
  const worker = id ? workers.find((x) => x.id === id) : undefined;
  // A worker that is turned off stops the item whatever else is set, Start now included.
  if (worker?.enabled === false) return { text: `Held: ${worker.name} is turned off. Turn it on in Settings to let it run.`, startable: false };
  if (paused) return { text: "Held: everything is paused (Pause all is on).", startable: true };
  if (projectPaused) return { text: `Held: the project ${projectPaused} is paused.`, startable: true };
  if (pipeline && pipeline.automation === false) return { text: `Held: the pipeline ${pipeline.name} is stopped.`, startable: true };
  if (worker?.automation === false) return { text: `Held: ${worker.name} is set to Manual.`, startable: true };
  // Before a builder is picked the engine only says so in words.
  const m = /^Automation is off for (.+?)(?:;|\.$)/.exec(w.reason ?? "");
  if (m) {
    const names = m[1]!;
    if (pipeline && names === pipeline.name) return { text: `Held: the pipeline ${pipeline.name} is stopped.`, startable: true };
    return { text: `Held: ${names} ${names.includes(", ") ? "are" : "is"} set to Manual.`, startable: true };
  }
  return null;
}
