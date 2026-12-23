/** Data shapes of the UI's report commands (host → renderer): the overview grid, runs and usage. */
import type { ItemRef } from "./reference.js";

/** The grid's columns, in pipeline order. `failed` counts items that failed in the last day. */
export const GRID_STAGES = ["running", "needs_you", "failed"] as const;
export type GridStage = (typeof GRID_STAGES)[number];

/** The stages a work item can be in, as the app shows them. */
export const STAGE_LABELS: Record<string, string> = {
  running: "Running",
  needs_you: "Needs you",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Samples a stage needs before "auto" follows them. */
export const AUTO_MIN_SAMPLES = 10;

/** Time and cost an item spent in one stage, from finished items. */
export interface StageStat {
  n: number;
  medianSec: number;
  p90Sec: number;
  /** Items with a known cost in this stage. */
  costN: number;
  medianUsd?: number;
  p90Usd?: number;
}

/** gray: normal; amber: waiting on you; red: failed, or waiting on you for over a day. */
export type CellState = "normal" | "amber" | "red";

export interface GridCell {
  count: number;
  /** When the oldest item entered this stage (ms). */
  oldestSince: number | null;
  state: CellState;
}

export interface GridRow {
  pipeline: string;
  name: string;
  automation: boolean;
  cells: Record<GridStage, GridCell>;
}

export interface AttentionItem {
  id: number;
  title: string;
  pipeline: string;
  stage: string;
  detail?: string;
  /** ms since it entered its stage. */
  ageMs: number;
}

/** A Needs attention row: one cause, its items, and one action. */
export interface AttentionGroup {
  key: string;
  kind: "failed" | "costly" | "approvals" | "questions";
  severity: "amber" | "red";
  title: string;
  items: AttentionItem[];
  action: { label: string; cmd?: "work.retry"; page?: "work" | "needs"; filter?: Record<string, string> };
}

export interface WorkGrid {
  at: number;
  stages: GridStage[];
  rows: GridRow[];
  totals: { active: number; needsYou: number; failed24h: number; done24h: number };
  attention: AttentionGroup[];
}

export interface AiCallRow {
  id: number;
  at: number;
  kind: string;
  provider: string;
  providerName?: string;
  model: string | null;
  task: string | null;
  reason: string | null;
  pipeline: string | null;
  worker: string | null;
  stage: string | null;
  work_id: number | null;
  workTitle?: string | null;
  session_id: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  cache_read: number | null;
  cache_write: number | null;
  images: number | null;
  duration_ms: number | null;
  cost_usd: number | null;
  cost_source: string | null;
  ok: number;
  error: string | null;
}

export interface RunningRun {
  workId: number;
  title: string;
  pipeline: string;
  stage: string;
  worker: string;
  startedAt: number;
  /** Recorded cost of this item's AI calls since the step started. */
  costSoFar: number;
  calls: number;
}

export interface RunsList {
  running: RunningRun[];
  calls: AiCallRow[];
  /** Values for the filter dropdowns. */
  options: { pipelines: string[]; workers: string[]; models: string[] };
}

export type UsageBy = "project" | "pipeline" | "worker" | "model" | "task" | "provider" | "failover";

export interface UsageTotals {
  /** Known cost in dollars (vendor-reported, priced, and API-equivalent). */
  cost: number;
  /** The part of `cost` that is API-equivalent (a subscription's figure; not billed). */
  apiEquivalent: number;
  /** Calls with no known cost. */
  unknownCost: number;
  tokens: number;
  inputTokens: number;
  outputTokens: number;
  /** One AI call (an ask, a run turn, an image or a decision). */
  runs: number;
  avgCost: number;
  medianCost: number;
  /** Work items that reached done in the range. */
  completed: number;
  costPerCompleted: number | null;
}

/** What a group of AI calls cost and used. */
export interface UsageFigures {
  cost: number;
  apiEquivalent: number;
  unknownCost: number;
  tokens: number;
  runs: number;
  avgCost: number;
  /** Same key in the comparison range (null: not there); absent when not comparing. */
  prev?: { cost: number; runs: number; avgCost: number } | null;
}

/** One AI provider's usage, with the models used through it. */
export interface ProviderUsage extends UsageFigures {
  /** The provider's id. */
  key: string;
  label: string;
  /** `model` is null for calls recorded without one. */
  models: (UsageFigures & { model: string | null })[];
}

export interface UsageSummary {
  from: number;
  to: number;
  totals: UsageTotals;
  compare: { from: number; to: number; totals: UsageTotals } | null;
  series: { bucket: "hour" | "day"; keys: string[]; points: { start: number; values: Record<string, number> }[] };
  /** `label` is the provider's name, set only when the breakdown is by provider. */
  breakdown: (UsageFigures & { key: string; label?: string })[];
  /** Each AI provider with its models, when asked for (`providers: true`). Built from the same calls as `totals`. */
  providers?: { series: UsageSummary["series"]; rows: ProviderUsage[] };
}

export type ApiBy = "connection" | "type" | "tool" | "pipeline" | "step" | "project" | "kind" | "access" | "outcome";

export interface ApiTotals {
  /** One API call: a tool call, a trigger check or a blocker lookup. */
  calls: number;
  failed: number;
  reads: number;
  writes: number;
  /** Trigger checks. */
  polls: number;
  avgMs: number;
  /** 90th percentile of tool-call times (counted rows have no individual times). */
  p90Ms: number;
}

export interface ApiUsage {
  from: number;
  to: number;
  totals: ApiTotals;
  compare: { from: number; to: number; totals: ApiTotals } | null;
  series: { bucket: "hour" | "day"; keys: string[]; points: { start: number; values: Record<string, number>; failed: number }[] };
  breakdown: { key: string; label: string; calls: number; failed: number; reads: number; writes: number; avgMs: number; p90Ms: number; /** Same key in the comparison range (null: not there); absent when not comparing. */ prev?: { calls: number; failed: number; avgMs: number } | null }[];
}

/** A project's Summary: history over a range. */
export interface ProjectSummary {
  from: number;
  to: number;
  totals: {
    done: number;
    failed: number;
    cancelled: number;
    /** Items not final. */
    active: number;
    /** Open needs. */
    needsYou: number;
    /** done ÷ (done + failed); null when there are none. */
    successRate: number | null;
    /** Median created→done time; null when none are done. */
    medianDoneMs: number | null;
    costUsd: number;
    aiCalls: number;
    logCount: number;
    logWarnings: number;
  };
  byPipeline: { pipeline: string; name: string; done: number; failed: number; active: number; costUsd: number; medianDoneMs: number | null }[];
  recent: { id: number; title: string; pipeline: string; pipelineName: string; stage: "done" | "failed"; at: number; ref: ItemRef | null }[];
}

/** One entry of a project's log, with names for the pipeline and the item. */
export interface ProjectLogEntry {
  id: number;
  project: string;
  at: number;
  level: string;
  title: string | null;
  text: string;
  pipeline: string | null;
  pipelineName: string | null;
  workId: number | null;
  workTitle: string | null;
  step: string | null;
  stepRun: number | null;
  test: boolean;
}
