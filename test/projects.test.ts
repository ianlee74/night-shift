import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { BudgetBook } from "../src/core/budgets.js";
import { AppNotifyRule, PipelineConfig, WorkerConfig } from "../src/core/config.js";
import { Store } from "../src/core/store.js";

/** Projects: a pipeline's and worker's project, and a budget that counts a whole project. */

function setup() {
  const now = Date.now();
  const s = new Store(new DatabaseSync(":memory:"), () => now);
  s.putConfig("project", { id: "web", name: "Website" });
  s.putConfig("project", { id: "ops", name: "Operations" });
  for (const [id, project] of [["a", "web"], ["b", "web"], ["c", "ops"], ["d", undefined]] as const) s.putConfig("pipeline", { id, name: id, triage: "t", ...(project ? { project } : {}) });
  const spend = (pipeline: string, costUsd: number) => s.recordAi({ kind: "ask", provider: "p", pipeline, usage: { costUsd, costSource: "vendor" }, durationMs: 1, ok: true });
  return { s, spend, book: new BudgetBook(s, () => now) };
}

describe("projects", () => {
  it("keeps a pipeline's and a worker's project, and none by default", () => {
    expect(PipelineConfig.parse({ id: "x", name: "X", triage: "t" }).project).toBeUndefined();
    expect(PipelineConfig.parse({ id: "x", name: "X", triage: "t", project: "web" }).project).toBe("web");
    expect(WorkerConfig.parse({ id: "w", name: "W", role: "builder", module: "m", project: "web" }).project).toBe("web");
    expect(AppNotifyRule.parse({ id: "r", on: ["failed"], connector: "c" }).projects).toEqual([]);
    const { s } = setup();
    expect(s.listConfig("project").map((p) => p.name).sort()).toEqual(["Operations", "Website"]);
  });

  it("a project budget counts every pipeline in the project and nothing else", () => {
    const { spend, book } = setup();
    spend("a", 2);
    spend("b", 3);
    spend("c", 50);
    spend("d", 70);
    book.set([{ id: "web-day", scope: "project", target: "web", period: "day", limitUsd: 5 }]);
    const [state] = book.states();
    expect(state!.spent).toBe(5);
    expect(state!.state).toBe("over");
    expect(book.describe(state!)).toMatch(/^Website's daily budget/);
    // It holds calls for the project's pipelines only.
    expect(book.overFor("a").map((x) => x.budget.id)).toEqual(["web-day"]);
    expect(book.overFor("c")).toEqual([]);
    expect(book.overFor("d")).toEqual([]);
    expect(book.overFor(undefined)).toEqual([]);
  });

  it("a budget for a project with no pipelines counts nothing", () => {
    const { s, spend, book } = setup();
    s.putConfig("project", { id: "empty", name: "Empty" });
    spend("a", 9);
    book.set([{ id: "e", scope: "project", target: "empty", period: "day", limitUsd: 1 }]);
    expect(book.states()[0]!.spent).toBe(0);
  });

  it("a project budget needs its project", () => {
    const { book } = setup();
    expect(() => book.set([{ id: "x", scope: "project", period: "day", limitUsd: 1 }])).toThrow();
  });
});
