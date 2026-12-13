import { describe, expect, it } from "vitest";
import { limitOf } from "../src/providers/claude-code.js";
import { allPaused, countdown, creditWindow, limitsLine, usedScore, windowText, windowTone, worstTone, type LimitsEntry } from "../src/shared/limits.js";

describe("credit windows", () => {
  it("derives used% from the top-off", () => {
    expect(creditWindow(25, 25)).toMatchObject({ usedPct: 0, state: "ok" });
    expect(creditWindow(12.5, 25).usedPct).toBe(50);
    expect(windowTone(creditWindow(5, 25))).toBe("amber");
    expect(creditWindow(5, 25).usedPct).toBe(80);
    expect(creditWindow(2, 25).usedPct).toBe(92);
    expect(windowTone(creditWindow(2, 25))).toBe("red");
    for (const r of [0, -1]) expect(creditWindow(r, 25)).toMatchObject({ usedPct: 100, state: "limited" });
    expect(windowTone(creditWindow(0, 25))).toBe("black");
    expect(creditWindow(40, 25).usedPct).toBe(0);
  });
  it("words it", () => {
    expect(windowText(creditWindow(12.4, 25))).toBe("credit $12.40 left of $25 (50% used)");
    expect(windowText(creditWindow(0, 25))).toBe("credit used up");
    expect(limitsLine("t", { name: "T", type: "typesafe", kind: "prepaid", windows: [] })).toBe("t: no credit reading yet; shown after the next status check");
    expect(limitsLine("t", { name: "T", type: "typesafe", kind: "prepaid", windows: [creditWindow(12.4, 25)] })).toContain("credit $12.40 left");
  });
});

describe("limitOf", () => {
  it("maps the window types", () => {
    expect(limitOf({ status: "allowed", rateLimitType: "five_hour" })).toMatchObject({ kind: "five_hour", state: "ok" });
    expect(limitOf({ status: "allowed", rateLimitType: "seven_day" })).toMatchObject({ kind: "weekly" });
    expect(limitOf({ status: "allowed", rateLimitType: "seven_day_opus" })).toMatchObject({ kind: "weekly_model", label: "Opus" });
    expect(limitOf({ status: "allowed", rateLimitType: "weird" })).toMatchObject({ kind: "other", label: "weird" });
  });
  it("maps status, utilization and reset time", () => {
    expect(limitOf({ status: "allowed_warning", rateLimitType: "five_hour", utilization: 0.62, resetsAt: 1700000000 })).toEqual({ kind: "five_hour", state: "warning", usedPct: 62, resetsAt: new Date(1700000000 * 1000).toISOString() });
    expect(limitOf({ status: "rejected", rateLimitType: "five_hour" })?.state).toBe("limited");
  });
  it("leaves the percent unset when missing, and never throws", () => {
    expect(limitOf({ status: "allowed", rateLimitType: "five_hour" })?.usedPct).toBeUndefined();
    for (const x of [null, undefined, 5, "x", [], { utilization: {} }]) expect(() => limitOf(x)).not.toThrow();
    expect(limitOf(null)).toBeNull();
  });
});

describe("limit display helpers", () => {
  it("colours by threshold", () => {
    expect(windowTone({ kind: "five_hour", state: "ok", usedPct: 69 })).toBe("green");
    expect(windowTone({ kind: "five_hour", state: "ok", usedPct: 70 })).toBe("amber");
    expect(windowTone({ kind: "five_hour", state: "ok", usedPct: 89 })).toBe("amber");
    expect(windowTone({ kind: "five_hour", state: "ok", usedPct: 90 })).toBe("red");
    expect(windowTone({ kind: "five_hour", state: "ok", usedPct: 99 })).toBe("red");
    expect(windowTone({ kind: "five_hour", state: "ok", usedPct: 100 })).toBe("black");
    expect(windowTone({ kind: "five_hour", state: "warning" })).toBe("amber");
    expect(windowTone({ kind: "five_hour", state: "limited" })).toBe("black");
    expect(worstTone([{ kind: "five_hour", state: "ok", usedPct: 95 }, { kind: "weekly", state: "limited" }])).toBe("black");
  });
  it("takes the worst tone", () => {
    expect(worstTone([{ kind: "five_hour", state: "ok", usedPct: 50 }, { kind: "weekly", state: "ok", usedPct: 92 }])).toBe("red");
    expect(worstTone([{ kind: "five_hour", state: "ok", usedPct: 75 }, { kind: "weekly", state: "warning" }])).toBe("amber");
    expect(worstTone([])).toBe("green");
  });
  it("prints a line per account", () => {
    expect(limitsLine("a", { name: "A", type: "claude-code", kind: "api", windows: [] })).toContain("pay as you go");
    expect(limitsLine("a", { name: "A", type: "claude-code", kind: "subscription", windows: [] })).toContain("no reading yet");
    expect(limitsLine("a", { name: "A", type: "claude-code", kind: "subscription", windows: [{ kind: "five_hour", state: "ok", usedPct: 62 }] })).toContain("5-hour 62%");
    expect(usedScore({ name: "A", type: "x", kind: "subscription", windows: [{ kind: "weekly", state: "limited" }] })).toBe(100);
  });
});

describe("allPaused", () => {
  const now = Date.parse("2026-12-02T15:00:00Z");
  const e = (kind: LimitsEntry["kind"], pausedUntil?: string): LimitsEntry => ({ name: "x", type: "t", kind, windows: [], ...(pausedUntil ? { pausedUntil } : {}) });
  const at = (min: number) => new Date(now + min * 60_000).toISOString();
  it("is null with no accounts, an unpaused account or an expired pause", () => {
    expect(allPaused({}, now)).toBeNull();
    expect(allPaused({ a: e("subscription", at(5)), b: e("subscription") }, now)).toBeNull();
    expect(allPaused({ a: e("subscription", at(-1)) }, now)).toBeNull();
  });
  it("gives the earliest end and the count, across kinds", () => {
    expect(allPaused({ a: e("api", at(90)), b: e("subscription", at(20)) }, now)).toEqual({ until: at(20), count: 2 });
  });
});

describe("countdown", () => {
  const H = 3_600_000;
  it("formats h:mm:ss under a day and days from then", () => {
    expect(countdown(0)).toBe("0:00:00");
    expect(countdown(-5)).toBe("0:00:00");
    expect(countdown(59_000)).toBe("0:00:59");
    expect(countdown(H + 4 * 60_000 + 9000)).toBe("1:04:09");
    expect(countdown(24 * H - 1000)).toBe("23:59:59");
    expect(countdown(24 * H)).toBe("1 d 0 h");
    expect(countdown(50 * H)).toBe("2 d 2 h");
  });
});
