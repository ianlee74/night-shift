import type { AiCall, LedgerExtra, StepRun } from "./types.js";

/** How long an item's steps have run so far: finished step runs plus the ones still going. */
export const ranFor = (x: LedgerExtra, now: number) => (x.runMs ?? 0) + (x.runningSince ?? []).reduce((t, s) => t + Math.max(0, now - s), 0);

export interface RefTotals {
  /** Sum of ranFor over the items with ledger data. */
  ms: number;
  /** Some item has run time or a running step run. */
  timed: boolean;
  /** Some item has a step run going now. */
  running: boolean;
  /** Sum of the known costs; null when none is known. */
  cost: number | null;
  calls: number;
  /** Items with calls but no known cost. */
  unknown: number;
}

/** Run time and cost of one reference's items, added up. Items with no ledger data add nothing. */
export function refTotals(extras: (LedgerExtra | undefined)[], now: number): RefTotals {
  const t: RefTotals = { ms: 0, timed: false, running: false, cost: null, calls: 0, unknown: 0 };
  for (const x of extras) {
    if (!x) continue;
    t.ms += ranFor(x, now);
    if (x.runMs || x.runningSince?.length) t.timed = true;
    if (x.runningSince?.length) t.running = true;
    t.calls += x.calls;
    if (x.costUsd !== null && x.costUsd !== undefined) t.cost = (t.cost ?? 0) + x.costUsd;
    else if (x.calls > 0) t.unknown++;
  }
  return t;
}

/** Pure sums for the inspector's header and Steps: one place, so the header, AI calls tab and rows agree. */

export interface ItemCostTotals {
  /** Sum of the known call costs. */
  cost: number;
  /** The part of it that is API-equivalent (subscription, not billed). */
  apiEq: number;
  /** Calls with no known cost. */
  unknown: number;
  calls: number;
}

export function itemCost(ai: AiCall[]): ItemCostTotals {
  const known = ai.filter((c) => c.cost_usd !== null && c.cost_usd !== undefined);
  return {
    cost: known.reduce((x, c) => x + c.cost_usd!, 0),
    apiEq: known.filter((c) => c.cost_source === "api-equivalent").reduce((x, c) => x + c.cost_usd!, 0),
    unknown: ai.length - known.length,
    calls: ai.length,
  };
}

/** A run's cost: what it recorded when it ended, else its AI calls (a running or stopped run). */
export function runCost(r: StepRun, ai: AiCall[]): number {
  if (r.cost_usd !== null && r.cost_usd !== undefined) return r.cost_usd;
  return ai.filter((c) => c.step_run === r.id).reduce((x, c) => x + (c.cost_usd ?? 0), 0);
}

/** How long a run ran: start to end, or start to now while it runs. Waiting isn't counted (as the ledger's Run time). */
export function runMs(r: StepRun, now: number): number {
  if (r.ended_at !== null && r.ended_at !== undefined) return Math.max(0, r.ended_at - r.started_at);
  return r.status === "running" ? Math.max(0, now - r.started_at) : 0;
}

export function runTime(steps: StepRun[], now: number): number {
  return steps.reduce((x, r) => x + runMs(r, now), 0);
}

export interface Total {
  cost: number;
  ms: number;
}

/** After each run, oldest first: the cost and run time of it and every run before it. */
export function runningTotals(steps: StepRun[], ai: AiCall[], now: number): Total[] {
  let cost = 0;
  let ms = 0;
  return steps.map((r) => {
    cost += runCost(r, ai);
    ms += runMs(r, now);
    return { cost, ms };
  });
}

/** Cost of AI calls made outside any step run (an Ask me chat), which the running totals leave out. */
export function outsideSteps(ai: AiCall[]): number {
  return ai.filter((c) => !c.step_run).reduce((x, c) => x + (c.cost_usd ?? 0), 0);
}

/** A stretch of back-to-back runs of the same step. */
export interface RunGroup {
  step: string;
  runs: StepRun[];
}

/** Back-to-back runs of one step fold into one group; a revisit later stays its own group. */
export function collapseRepeats(steps: StepRun[]): RunGroup[] {
  const out: RunGroup[] = [];
  for (const r of steps) {
    const last = out.at(-1);
    if (last && last.step === r.step && last.runs[0]!.branch_id === r.branch_id) last.runs.push(r);
    else out.push({ step: r.step, runs: [r] });
  }
  return out;
}

export interface StepShare {
  step: string;
  runs: StepRun[];
  ms: number;
  cost: number;
  /** Status of its last run. */
  status: string;
  failed: number;
}

/** One entry per distinct step, first-seen order: its runs, time and cost (the step bar). */
export function stepShares(steps: StepRun[], ai: AiCall[], now: number): StepShare[] {
  const by = new Map<string, StepShare>();
  for (const r of steps) {
    let s = by.get(r.step);
    if (!s) by.set(r.step, (s = { step: r.step, runs: [], ms: 0, cost: 0, status: r.status, failed: 0 }));
    s.runs.push(r);
    s.ms += runMs(r, now);
    s.cost += runCost(r, ai);
    s.status = r.status;
    if (r.status === "error") s.failed++;
  }
  return [...by.values()];
}
