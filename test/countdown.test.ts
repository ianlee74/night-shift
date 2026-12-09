import { describe, expect, it } from "vitest";
import { countdown, span } from "../src/renderer/pages/pipeline/countdown.js";

describe("trigger countdown text", () => {
  const on = { running: true, paused: false, now: 1_000_000 };
  it("shows the time left, or why there's none", () => {
    expect(countdown({ last: 0, next: 1_000_000 + 125_000, checking: false }, on)).toEqual({ text: "next check 2:05", tone: "" });
    expect(countdown({ last: 0, next: 1_000_000, checking: false }, on)?.text).toBe("checking soon");
    expect(countdown({ last: 0, next: 2_000_000, checking: true }, on)?.text).toBe("checking…");
    expect(countdown({ last: 0, next: 2_000_000, checking: false }, { ...on, running: false })?.text).toBe("stopped");
    expect(countdown({ last: 0, next: 2_000_000, checking: false }, { ...on, paused: true })?.text).toBe("paused");
    expect(countdown({ last: null, next: null, checking: false }, on)).toBe(null);
    expect(countdown(undefined, on)).toBe(null);
  });
  it("shows no countdown for a connection that hears about new work live", () => {
    const live = { last: 0, next: 1_000_000 + 125_000, checking: false, live: true };
    expect(countdown(live, on)).toBe(null);
    expect(countdown({ ...live, next: 1_000_000 }, on)).toBe(null);
    expect(countdown({ ...live, checking: true }, on)?.text).toBe("checking…");
    expect(countdown(live, { ...on, paused: true })?.text).toBe("paused");
    expect(countdown({ ...live, live: false }, on)?.text).toBe("next check 2:05");
  });
  it("says when it's waiting for its pipeline to have space", () => {
    const held = { last: 0, next: 1_000_000, checking: false, held: true };
    expect(countdown(held, on)).toEqual({ text: "waiting for space", tone: "warn" });
    expect(countdown({ ...held, checking: true }, on)?.text).toBe("checking…");
    expect(countdown(held, { ...on, running: false })?.text).toBe("stopped");
  });
  it("formats spans", () => {
    expect(span(59)).toBe("0:59");
    expect(span(3725)).toBe("1:02:05");
    expect(span(2 * 86_400 + 3 * 3600)).toBe("2d 3h");
  });
});
