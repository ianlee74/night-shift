import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { countLabel, pausable, runBulk, stoppable, type BulkRow } from "../src/renderer/pages/home/bulk.js";

const row = (id: string, o: Partial<BulkRow> = {}): BulkRow => ({ id, name: `Name ${id}`, running: true, ...o });
const rows = [
  row("a"),
  row("b", { paused: true }),
  row("c", { running: false }),
  row("d", { running: false, paused: true }),
  row("e", { heldBy: "focus" }),
  row("f", { heldBy: "focus", paused: true }),
];
const ids = (r: BulkRow[]) => r.map((x) => x.id);

describe("bulk selection", () => {
  it("stoppable: running rows, including paused and focus-held, in order", () => {
    expect(ids(stoppable(rows))).toEqual(["a", "b", "e", "f"]);
  });
  it("pausable: running, not paused, not focus-held", () => {
    expect(ids(pausable(rows))).toEqual(["a"]);
  });
  it("both are empty for an empty list or only stopped rows", () => {
    const stopped = [row("c", { running: false }), row("d", { running: false, paused: true })];
    for (const list of [[], stopped]) {
      expect(stoppable(list)).toEqual([]);
      expect(pausable(list)).toEqual([]);
    }
  });
  it("countLabel", () => {
    expect(countLabel(1)).toBe("1 pipeline");
    expect(countLabel(3)).toBe("3 pipelines");
  });
});

describe("runBulk", () => {
  it("calls every id even when one throws, then reports the failures", async () => {
    const seen: string[] = [];
    const list = [row("a"), row("b"), row("c")];
    await expect(
      runBulk(list, "stop", async (id: string) => {
        seen.push(id);
        if (id === "b") throw new Error("Unknown pipeline");
      }),
    ).rejects.toThrow("Couldn't stop 1 of 3: Name b: Unknown pipeline");
    expect(seen).toEqual(["a", "b", "c"]);
  });
  it("resolves when all succeed", async () => {
    await expect(runBulk([row("a")], "pause", async () => {})).resolves.toBeUndefined();
  });
});

describe("wiring", () => {
  const read = (p: string) => readFileSync(p, "utf8");
  it("only the Pipelines page turns the bar on", () => {
    expect(read("src/renderer/pages/Pipelines.tsx")).toMatch(/<PipelineRows bulk \/>/);
    expect(read("src/renderer/pages/Overview.tsx")).toMatch(/<PipelineRows activeOnly \/>/);
    expect(read("src/renderer/pages/Pipelines.tsx")).not.toContain("activeOnly");
  });
  it("PipelineRows has the labels and confirms before stopping", () => {
    const src = read("src/renderer/pages/home/PipelineRows.tsx");
    expect(src).toContain("Stop all listed");
    expect(src).toContain("Pause all listed");
    expect(src).toContain("window.confirm");
  });
});
