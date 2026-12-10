import { describe, expect, it } from "vitest";
import { collapseRepeats, itemCost, outsideSteps, runCost, runningTotals, runTime, stepShares } from "../src/renderer/pages/work/totals.js";
import type { AiCall, StepRun } from "../src/renderer/pages/work/types.js";

const call = (id: number, cost: number | null, step_run: number | null = null, cost_source: string | null = null): AiCall => ({
  id,
  at: 0,
  provider: "p",
  model: null,
  task: null,
  reason: null,
  step_run,
  cost_usd: cost,
  cost_source,
  duration_ms: null,
  input_tokens: null,
  output_tokens: null,
  ok: 1,
  error: null,
});

const run = (id: number, step: string, took: number | null, cost: number | null, status = "ok", attempt = 1): StepRun => ({
  id,
  branch_id: 1,
  step,
  kind: "ai",
  attempt,
  started_at: 1_000_000 + id * 10_000_000,
  ended_at: took === null ? null : 1_000_000 + id * 10_000_000 + took,
  status,
  output: null,
  error: null,
  cost_usd: cost,
});

const S = 1000;
const M = 60 * S;

// Item #99, shortened: loops, a retry, a running step, and an Ask me chat outside any step.
const steps: StepRun[] = [
  run(1, "triage", 6 * S, 0.02),
  run(2, "plan", 2 * M + 10 * S, 0.38),
  run(3, "implement", 8 * M, 1.1, "error", 1),
  run(4, "implement", 7 * M + 30 * S, 0.95, "error", 2),
  run(5, "implement", 9 * M, 1.2, "ok", 3),
  run(6, "test", 80 * S, 0),
  run(7, "fix", 3 * M, 0.4),
  run(8, "test", 75 * S, 0),
  run(9, "fix", 2 * M + 50 * S, 0.35),
  run(10, "test", 70 * S, 0),
  run(11, "review", 2 * M, 0.3),
  run(12, "implement", 4 * M, 0.6),
  run(13, "test", 65 * S, 0),
  run(14, "review", 100 * S, 0.25),
  run(15, "confirm", 12 * S, 0.05),
  run(16, "push", 20 * S, 0),
  run(17, "open-pr", 8 * S, 0),
  { ...run(18, "monitor-ci", null, null, "running"), started_at: 0 },
];
const ai: AiCall[] = [...steps.slice(0, 17).map((r) => call(r.id, r.cost_usd, r.id)), call(100, 0.04, 18), call(101, 0.12, null)];
const NOW = 6 * M;

describe("itemCost", () => {
  it("sums known costs and counts the rest", () => {
    const t = itemCost([call(1, 1, 1, "api-equivalent"), call(2, 0.5), call(3, null)]);
    expect(t.cost).toBeCloseTo(1.5);
    expect(t.apiEq).toBeCloseTo(1);
    expect(t.unknown).toBe(1);
    expect(t.calls).toBe(3);
  });
  it("is zero with no calls", () => expect(itemCost([])).toEqual({ cost: 0, apiEq: 0, unknown: 0, calls: 0 }));
});

describe("runTime", () => {
  it("adds finished runs and a running run up to now", () => {
    expect(runTime([run(1, "a", 1000, 0), { ...run(2, "b", null, null, "running"), started_at: 10_000 }], 15_000)).toBe(6000);
  });
  it("leaves out runs that never ended and aren't running", () => {
    expect(runTime([run(1, "a", null, null, "waiting")], 99_999_999)).toBe(0);
  });
});

describe("runCost", () => {
  it("uses the recorded cost of an ended run", () => expect(runCost(steps[1]!, ai)).toBe(0.38));
  it("sums the AI calls of a running run", () => expect(runCost(steps[17]!, ai)).toBeCloseTo(0.04));
  it("sums the AI calls of a stopped run with no recorded cost", () => {
    expect(runCost(run(5, "x", 1000, null, "stopped"), [call(1, 0.2, 5), call(2, 0.3, 5), call(3, 9, 6)])).toBeCloseTo(0.5);
  });
});

describe("runningTotals and outsideSteps", () => {
  const t = runningTotals(steps, ai, NOW);
  it("reads like the sample item along the way", () => {
    expect(t[4]!.cost).toBeCloseTo(3.65);
    expect(t[4]!.ms).toBe(26 * M + 46 * S);
    expect(t[9]!.cost).toBeCloseTo(4.4);
    expect(t[13]!.cost).toBeCloseTo(5.55);
    expect(t[17]!.cost).toBeCloseTo(5.64);
    expect(t[17]!.ms).toBe(51 * M + 46 * S);
  });
  it("adds to the item's cost with the outside-steps line", () => {
    expect(outsideSteps(ai)).toBeCloseTo(0.12);
    expect(t[17]!.cost + outsideSteps(ai)).toBeCloseTo(itemCost(ai).cost);
  });
});

describe("collapseRepeats", () => {
  const g = collapseRepeats(steps);
  it("folds only back-to-back runs", () => {
    expect(g.map((x) => `${x.step}${x.runs.length > 1 ? `×${x.runs.length}` : ""}`)).toEqual([
      "triage", "plan", "implement×3", "test", "fix", "test", "fix", "test", "review", "implement", "test", "review", "confirm", "push", "open-pr", "monitor-ci",
    ]);
  });
  it("is empty with no runs", () => expect(collapseRepeats([])).toEqual([]));
});

describe("stepShares", () => {
  const s = stepShares(steps, ai, NOW);
  it("gives one entry per step in first-seen order, joining revisits", () => {
    expect(s.map((x) => x.step)).toEqual(["triage", "plan", "implement", "test", "fix", "review", "confirm", "push", "open-pr", "monitor-ci"]);
    const impl = s[2]!;
    expect(impl.runs).toHaveLength(4);
    expect(impl.failed).toBe(2);
    expect(impl.cost).toBeCloseTo(3.85);
    expect(impl.ms).toBe(28 * M + 30 * S);
  });
  it("takes the status of the last run", () => expect(s.at(-1)!.status).toBe("running"));
});
