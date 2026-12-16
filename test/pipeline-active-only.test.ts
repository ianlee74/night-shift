import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { activeOnly, hiddenCounts } from "../src/renderer/pages/home/active.js";

const row = (id: string, inFlight: number, errors = 0) => ({ id, inFlight, errors });

describe("activeOnly", () => {
  it("keeps rows with work in flight, drops idle ones, keeps order", () => {
    const rows = [row("a", 0), row("b", 2), row("c", 0, 1), row("d", 1)];
    expect(activeOnly(rows).map((r) => r.id)).toEqual(["b", "d"]);
  });
});

describe("hiddenCounts", () => {
  it("counts idle rows and idle rows with problems only", () => {
    const rows = [row("a", 0), row("b", 2, 3), row("c", 0, 1), row("d", 1)];
    expect(hiddenCounts(rows)).toEqual({ hidden: 2, withProblems: 1 });
  });
  it("is zero when everything is active", () => {
    expect(hiddenCounts([row("a", 1), row("b", 4, 2)])).toEqual({ hidden: 0, withProblems: 0 });
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("PipelineRows has the active-only states", () => {
    const src = read("src/renderer/pages/home/PipelineRows.tsx");
    for (const s of ["activeOnly", "ov-none-active", "ov-hidden", "Nothing in flight right now", "All pipelines", "No pipelines yet"]) expect(src).toContain(s);
  });
  it("Overview uses it under Active pipelines", () => {
    const src = read("src/renderer/pages/Overview.tsx");
    expect(src).toContain("<PipelineRows activeOnly />");
    expect(src).toContain("Active pipelines");
  });
});
