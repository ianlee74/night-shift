import { describe, expect, it } from "vitest";
import { limitOf } from "../src/providers/claude-code.js";
import { limitsLine, usedScore, windowTone, worstTone } from "../src/shared/limits.js";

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
    expect(windowTone({ kind: "five_hour", state: "ok", usedPct: 100 })).toBe("red");
    expect(windowTone({ kind: "five_hour", state: "warning" })).toBe("amber");
    expect(windowTone({ kind: "five_hour", state: "limited" })).toBe("red");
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
