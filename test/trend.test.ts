import { describe, expect, it } from "vitest";
import { trendOf } from "../src/shared/trend.js";

describe("trendOf", () => {
  it("returns null for missing or non-finite values", () => {
    expect(trendOf(null, 1)).toBeNull();
    expect(trendOf(1, undefined)).toBeNull();
    expect(trendOf(NaN, 1)).toBeNull();
    expect(trendOf(1, Infinity)).toBeNull();
  });
  it("handles a previous value of zero", () => {
    expect(trendOf(0, 0)).toEqual({ dir: "flat", pct: 0, tone: null });
    expect(trendOf(3, 0)).toEqual({ dir: "up", pct: null, tone: null });
    expect(trendOf(3, 0, { lowerIsBetter: true })).toEqual({ dir: "up", pct: null, tone: "bad" });
  });
  it("works out up and down percentages", () => {
    expect(trendOf(125, 100)).toMatchObject({ dir: "up", pct: 25 });
    expect(trendOf(80, 100)).toMatchObject({ dir: "down", pct: -20 });
  });
  it("treats small changes as flat with flatBelowPct", () => {
    expect(trendOf(100.5, 100, { flatBelowPct: 1 })?.dir).toBe("flat");
    expect(trendOf(101.5, 100, { flatBelowPct: 1 })?.dir).toBe("up");
  });
  it("equal non-zero values are flat", () => {
    expect(trendOf(5, 5)).toEqual({ dir: "flat", pct: 0, tone: null });
  });
  it("sets tone only with lowerIsBetter", () => {
    expect(trendOf(2, 1)?.tone).toBeNull();
    expect(trendOf(2, 1, { lowerIsBetter: true })?.tone).toBe("bad");
    expect(trendOf(1, 2, { lowerIsBetter: true })?.tone).toBe("good");
    expect(trendOf(2, 2, { lowerIsBetter: true })?.tone).toBeNull();
  });
});
