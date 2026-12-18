import { describe, expect, it } from "vitest";
import { PipelineConfig } from "../src/core/graph.js";
import { SAMPLE_FILES } from "../src/core/samples.generated.js";
import { parseSample } from "../src/core/samples.js";
import { checkPipeline, type CheckContext } from "../src/core/validate.js";

const ctx: CheckContext = { connectors: new Map(), functions: new Map() };

const pipe = (trigger: object) =>
  PipelineConfig.parse({
    id: "p",
    name: "P",
    triggers: [{ id: "s", kind: "schedule", ...trigger }],
    steps: [{ id: "go", name: "Go", kind: "build", mode: "text", prompt: "x" }],
    edges: [{ from: "s", to: "go" }],
  });
const msgs = (trigger: object, level: "error" | "warning") =>
  checkPipeline(pipe(trigger), ctx)
    .filter((x) => x.level === level)
    .map((x) => x.message);

describe("schedule validation", () => {
  it("needs an interval or times", () => {
    expect(msgs({}, "error")).toContain('Schedule "s" needs an interval ("everySec") or times ("at").');
  });

  it("warns that an interval wins over times and days", () => {
    expect(msgs({ everySec: 86400, at: ["09:00"] }, "warning")).toContain('Schedule "s" runs every 1 day; its times and days are ignored.');
    expect(msgs({ everySec: 3600, days: ["mon"] }, "warning")).toContain('Schedule "s" runs every 1 hour; its times and days are ignored.');
  });

  it("warns when days of the month or months have no times", () => {
    expect(msgs({ everySec: 3600, monthDays: [1] }, "warning").some((m) => /no times/.test(m))).toBe(false);
    expect(msgs({ monthDays: [1] }, "warning").some((m) => /no times/.test(m))).toBe(true);
    expect(msgs({ months: ["jan"] }, "warning").some((m) => /no times/.test(m))).toBe(true);
  });

  it("errors on a schedule that can never fire", () => {
    expect(msgs({ at: ["09:00"], monthDays: [30, 31], months: ["feb"] }, "error")).toContain('Schedule "s" never runs: no month in it has those days.');
  });

  it("warns about days 29 to 31 without last, once, naming the smallest", () => {
    const w = msgs({ at: ["09:00"], monthDays: [31, 30] }, "warning").filter((m) => /skips months/.test(m));
    expect(w).toEqual(['Schedule "s" skips months that have no day 30; add "last" for the end of the month.']);
    expect(msgs({ at: ["09:00"], monthDays: [31, "last"] }, "warning").some((m) => /skips months/.test(m))).toBe(false);
  });

  it("accepts the usual schedules without errors", () => {
    expect(msgs({ at: ["09:00"], monthDays: [1, 15] }, "error")).toEqual([]);
    expect(msgs({ at: ["06:00"], monthDays: [1], months: ["jan"] }, "error")).toEqual([]);
    expect(msgs({ at: ["09:00"], monthDays: [29], months: ["feb"] }, "error")).toEqual([]);
  });

  it("rejects bad values in the schema", () => {
    const bad = (t: object) => PipelineConfig.safeParse({ id: "p", name: "P", triggers: [{ id: "s", kind: "schedule", at: ["09:00"], ...t }], steps: [], edges: [] }).success;
    expect(bad({ monthDays: [0] })).toBe(false);
    expect(bad({ monthDays: [32] })).toBe(false);
    expect(bad({ monthDays: ["first"] })).toBe(false);
    expect(bad({ months: ["foo"] })).toBe(false);
    expect(bad({ monthDays: [1, "last"], months: ["jan"] })).toBe(true);
  });
});

describe("existing pipelines are unchanged", () => {
  it("parsed sample triggers get no monthDays or months key", () => {
    for (const f of SAMPLE_FILES) {
      const s = parseSample(f.id, f.text);
      const r = PipelineConfig.safeParse(s.doc.pipelines[0]);
      if (!r.success) continue;
      for (const t of r.data.triggers) {
        expect("monthDays" in t).toBe(false);
        expect("months" in t).toBe(false);
      }
    }
  });
});
