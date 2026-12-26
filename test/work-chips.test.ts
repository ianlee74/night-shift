import { describe, expect, it } from "vitest";
import { chipFor, defaultChip, needsInView } from "../src/renderer/pages/work/chips.js";

const go = (page: string, params: Record<string, string> = {}) => chipFor({ page, params });

describe("chipFor", () => {
  it("asks for none when plain", () => expect(go("work")).toBeNull());
  it("maps links to chips", () => {
    expect(go("needs")).toBe("needs");
    expect(go("needs", { pipeline: "p" })).toBe("needs");
    expect(go("work", { stage: "needs_you" })).toBe("needs");
    expect(go("work", { stage: "failed" })).toBe("failed");
    expect(go("work", { stage: "done" })).toBe("done");
    expect(go("work", { active: "1" })).toBe("active");
    expect(go("work", { stage: "running" })).toBe("active");
    expect(go("work", { id: "5" })).toBe("all");
    expect(go("work", { pipeline: "p" })).toBe("all");
  });
  it("accepts a chip link", () => {
    expect(go("work", { pipeline: "p", chip: "running" })).toBe("running");
    expect(go("work", { pipeline: "p", chip: "waiting" })).toBe("waiting");
    expect(go("work", { pipeline: "p", chip: "bogus" })).toBe("all");
    expect(go("work", { pipeline: "p", chip: "running", stage: "failed" })).toBe("failed");
  });
});

describe("defaultChip", () => {
  it("waits, falls back, or picks", () => {
    expect(defaultChip(null, false)).toBeNull();
    expect(defaultChip(null, true)).toBe("all");
    expect(defaultChip([], false)).toBe("all");
    expect(defaultChip([{}], false)).toBe("needs");
  });
});

describe("needsInView", () => {
  const needs = [{ pipeline: "a" }, { pipeline: "b" }];
  const has = (p: string) => p === "a";
  it("excludes other projects", () => expect(needsInView(needs, "", "proj", has)).toEqual([{ pipeline: "a" }]));
  it("includes all with no project", () => expect(needsInView(needs, "", null, has)).toHaveLength(2));
  it("narrows to a pipeline", () => expect(needsInView(needs, "b", null, has)).toEqual([{ pipeline: "b" }]));
});
