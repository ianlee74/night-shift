import { describe, expect, it } from "vitest";
import { ranFor, refTotals } from "../src/renderer/pages/work/totals.js";
import type { LedgerExtra } from "../src/renderer/pages/work/types.js";

const x = (o: Partial<LedgerExtra>): LedgerExtra => ({ id: 1, worker: null, model: null, costUsd: null, calls: 0, ...o });
const now = 10_000;

describe("refTotals", () => {
  it("sums run time and running time", () => {
    const t = refTotals([x({ runMs: 1000 }), x({ runMs: 500, runningSince: [now - 2000] })], now);
    expect(t.ms).toBe(3500);
    expect(t.timed).toBe(true);
    expect(t.running).toBe(true);
  });
  it("is untimed with no time at all", () => {
    const t = refTotals([x({ runMs: 0 }), undefined], now);
    expect(t.ms).toBe(0);
    expect(t.timed).toBe(false);
  });
  it("sums known costs and calls", () => {
    const t = refTotals([x({ costUsd: 0.5, calls: 2 }), x({ costUsd: null, calls: 0 }), x({ costUsd: 1.25, calls: 3 })], now);
    expect(t.cost).toBe(1.75);
    expect(t.calls).toBe(5);
    expect(t.unknown).toBe(0);
  });
  it("counts unknown costs", () => {
    const a = refTotals([x({ costUsd: null, calls: 2 })], now);
    expect([a.cost, a.calls, a.unknown]).toEqual([null, 2, 1]);
    const b = refTotals([x({ costUsd: null, calls: 2 }), x({ costUsd: 0.1, calls: 1 })], now);
    expect([b.cost, b.calls, b.unknown]).toEqual([0.1, 3, 1]);
  });
  it("is empty for an empty list", () => {
    expect(refTotals([], now)).toEqual({ ms: 0, timed: false, running: false, cost: null, calls: 0, unknown: 0 });
  });
  it("ranFor clamps a future start to 0", () => {
    expect(ranFor(x({ runningSince: [now + 5000] }), now)).toBe(0);
  });
});
