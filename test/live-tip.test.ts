import { describe, expect, it } from "vitest";
import { PILL_TONE, pillTip } from "../src/renderer/pages/pipeline/live-tip.js";

describe("live pill tooltip", () => {
  it("falls back to the label with no list or an empty one", () => {
    expect(pillTip("1 waiting")).toBe("1 waiting");
    expect(pillTip("1 waiting", { items: [], more: 0 })).toBe("1 waiting");
  });
  it("lists items by number and title", () => {
    expect(pillTip("1 waiting", { items: [{ id: 90, title: "Hello", n: 1 }], more: 0 })).toBe("1 waiting:\n#90 Hello");
  });
  it("marks an item with several branches", () => {
    expect(pillTip("2 joined", { items: [{ id: 12, title: "T", n: 2 }], more: 0 })).toBe("2 joined:\n#12 T ×2");
  });
  it("ends with how many more", () => {
    const tip = pillTip("5 paused", { items: [{ id: 1, title: "A", n: 1 }], more: 3 });
    expect(tip.split("\n").at(-1)).toBe("and 3 more");
  });
});

describe("live pill tones", () => {
  it("colours running green, waiting pulsing green, paused and need-you amber", () => {
    expect(PILL_TONE.running).toBe("run");
    expect(PILL_TONE.ready).toBe("wait");
    expect(PILL_TONE.ready).not.toBe(PILL_TONE.running);
    expect(PILL_TONE.paused).toBe("warn");
    expect(PILL_TONE.needs_you).toBe("warn");
    expect(PILL_TONE.joined).toBeUndefined();
  });
});
