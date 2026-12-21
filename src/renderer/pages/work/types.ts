import type { ItemRef } from "../../../shared/reference.js";

/** Shapes the Work section reads from the engine (`work.list`, `work.show`, `needs.list`), and small helpers on them. */

export interface WorkItem {
  id: number;
  /** The number or tag the item is known by in its source. */
  ref?: ItemRef | null;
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

/** What the ledger adds per item when the engine has the `work.ledger` command. */
export interface LedgerExtra {
  id: number;
  worker: string | null;
  model: string | null;
  costUsd: number | null;
  calls: number;
  runMs?: number;
  runningSince?: number[];
}

/** A pipeline as its list command returns it (only what this section reads). */
export interface PipelineLite {
  id: string;
  name: string;
  running?: boolean;
  project?: string;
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
  workRef?: ItemRef | null;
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
  undo?: { optional?: boolean } | null;
  undone?: boolean;
}

/** What an open Ask me shows (`work.show` ask, `ask.list`). */
export interface AskCardData {
  needs: number;
  question: string;
  choices: string[];
  checklist: string[];
  /** Multiple-choice questions to show as buttons, and the output taken by itself once all are answered. */
  questions?: { question: string; options: string[]; multiple?: boolean }[] | null;
  goOn?: string | null;
  /** Also asked on the item's source (a GitHub issue): its ref, the comment, and why that last failed. */
  source?: { ref: string; url: string | null; error: string | null } | null;
  preview: string | null;
  previewRunning: boolean;
  dir: string | null;
  session: string | null;
  /** The app the session opens in ("Claude Code", "Codex"). */
  sessionApp?: string;
  held: boolean;
  /** A reply to your chat message is coming. */
  chatting?: boolean;
}

/** One branch of an item: where it is in the graph. */
export interface Branch {
  id: number;
  step: string;
  via: string | null;
  status: string;
  not_before: number | null;
  attempts: number;
  reason: string | null;
  released: number;
  created_at: number;
  updated_at: number;
}

/** One run of a step for an item (`work.show` steps; `work.step` adds input, result, AI and tool calls). */
export interface StepRun {
  id: number;
  branch_id: number | null;
  step: string;
  kind: string;
  attempt: number;
  started_at: number;
  ended_at: number | null;
  status: string;
  output: string | null;
  error: string | null;
  cost_usd: number | null;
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
  /** The step run this call was made for; null for calls outside any step (an Ask me chat). */
  step_run?: number | null;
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
  /** The pipeline version the item runs on, as major.minor.build. */
  graphVersionLabel?: string;
  /** What pauses its pipeline (Pause all, its project, the pipeline, a focus on others), or null. */
  heldBy?: "all" | "project" | "pipeline" | "focus" | null;
  id: number;
  pipeline: string;
  stage: string;
  title: string;
  description: string;
  type: string | null;
  target: string | null;
  origin?: { connector: string; ref: string; url?: string; data?: unknown };
  links: Link[];
  reason: string | null;
  outcome: string | null;
  attempts: number;
  notBefore: number | null;
  running: boolean;
  ask: AskCardData | null;
  branches: Branch[];
  steps: StepRun[];
  fields?: Record<string, unknown>;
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

export interface Hold {
  text: string;
  /** Start now gets it past this. */
  startable: boolean;
}

/**
 * Why an item that could run isn't running: the global pause, its project paused, or its pipeline
 * stopped. Null when nothing is holding it (or it's running, waiting on you, or over).
 */
export function holdReason(w: Detail, paused: boolean, pipeline: PipelineLite | undefined, projectPaused?: string | null, focusHeld?: boolean): Hold | null {
  if (w.running || FINAL.includes(w.stage) || w.stage === "needs_you") return null;
  if (paused) return { text: "Held: everything is paused (Pause all is on).", startable: true };
  if (projectPaused) return { text: `Held: the project ${projectPaused} is paused.`, startable: true };
  if (focusHeld) return { text: "Held: not in this `ns run --only`. Lift it with Run all.", startable: false };
  if (pipeline && pipeline.running === false) return { text: `Held: the pipeline ${pipeline.name} is stopped.`, startable: true };
  return null;
}
