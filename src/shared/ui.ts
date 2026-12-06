/** Data shapes of the UI's report commands (host → renderer): the overview grid, runs and usage. */

/** The grid's columns, in pipeline order. `failed` counts items that failed in the last day. */
export const GRID_STAGES = ["intake", "triaging", "ready", "waiting", "building", "verifying", "delivering", "monitoring", "needs_you", "failed"] as const;
export type GridStage = (typeof GRID_STAGES)[number];

export const STAGE_LABELS: Record<string, string> = {
  intake: "Intake",
  triaging: "Understanding",
  ready: "Ready",
  waiting: "Waiting",
  building: "Building",
  verifying: "Your check",
  delivering: "Delivering",
  monitoring: "Following up",
  needs_you: "Needs you",
  done: "Done",
  failed: "Failed",
  cancelled: "Cancelled",
};

/** Expected seconds per stage when the pipeline sets none (0: no limit). */
export const DEFAULT_EXPECTED: Record<string, number> = {
  intake: 15 * 60,
  triaging: 30 * 60,
  ready: 15 * 60,
  waiting: 60 * 60,
  building: 2 * 3600,
  delivering: 30 * 60,
  monitoring: 0,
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

/** gray: normal; amber: waiting on you or over its expected time; red: failed or stuck (3× over). */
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
  kind: "failed" | "overdue" | "costly" | "unrouted" | "approvals" | "questions" | "verify";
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

export interface UsageSummary {
  from: number;
  to: number;
  totals: UsageTotals;
  compare: { from: number; to: number; totals: UsageTotals } | null;
  series: { bucket: "hour" | "day"; keys: string[]; points: { start: number; values: Record<string, number> }[] };
  breakdown: { key: string; cost: number; apiEquivalent: number; unknownCost: number; tokens: number; runs: number; avgCost: number }[];
}
