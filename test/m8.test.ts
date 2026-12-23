import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { workCommands } from "../src/host/work-commands.js";
import { PipelineConfig } from "../src/core/graph.js";
import { defineConnector, defineFunction, defineProvider } from "../src/sdk/index.js";
import type { RunsList, UsageSummary, WorkGrid } from "../src/shared/ui.js";

/** Milestone 8's report commands: the overview grid, runs and usage, and module config schemas. */

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.UTC(2026, 5, 10, 12, 0, 0);

const tickets = defineConnector({
  kind: "connector",
  type: "fake-tickets",
  title: "Fake tickets",
  description: "Tickets for tests",
  secrets: ["apiKey"],
  configSchema: (z) => z.object({ url: z.string().describe("Where the tickets are"), max: z.number().int().default(5) }),
  create: () => ({ tools: () => [], call: async () => ({}) }),
});
const sorter = defineFunction({ kind: "function", name: "fake-sorter", title: "Fake sorter", step: "decision", outputs: ["a", "b"], run: async () => ({ output: "a" }) });
const ai = defineProvider({ kind: "provider", type: "fake-ai", title: "Fake AI", create: () => ({ ask: async () => ({ value: {} }) }) });

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-m8-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const reg = new Registry();
  for (const m of [tickets, sorter, ai]) reg.register(m);
  const clock = { now: T0 };
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "tix", name: "Tickets", type: "fake-tickets", config: { url: "x" }, enabled: true });
  s.putConfig("pipeline", PipelineConfig.parse({ id: "main", name: "Main", steps: [{ id: "bld", name: "Builder", kind: "build", mode: "text", prompt: "go" }] }));
  s.putConfig("pipeline", PipelineConfig.parse({ id: "side", name: "Side", running: true }));
  s.putConfig("provider", { id: "fa", name: "Fake AI", type: "fake-ai", config: {}, isDefault: true });
  const table = engineCommands({ engine: e, home: dir, modulesDir: path.join(dir, "modules"), reloadModules: async () => {} });
  const call = async <T>(cmd: string, args: unknown = {}) => {
    const r = await dispatch(table, cmd, args, { origin: "ui" });
    if (!r.ok) throw new Error(`${cmd}: ${r.error.message}`);
    return r.result as T;
  };
  /** A work item that entered `stage` `ageMs` ago. */
  const work = (title: string, stage: string, ageMs: number, pipeline = "main", set: Record<string, unknown> = {}) => {
    const id = s.createWork({ pipeline, origin: { connector: "tix", ref: title }, title, triageWorker: "" });
    s.db.prepare(`UPDATE work SET stage = ?, stage_since = ?, updated_at = ? WHERE id = ?`).run(stage, T0 - ageMs, T0 - ageMs, id);
    if (Object.keys(set).length) s.update(id, set as never);
    if (Object.keys(set).length) s.db.prepare("UPDATE work SET updated_at = ? WHERE id = ?").run(T0 - ageMs, id);
    return id;
  };
  return { e, s, clock, call, work, table };
}

describe("work.grid", () => {
  it("counts by pipeline and stage, colours cells and lists what needs attention", async () => {
    const { s, call, work } = setup();
    work("fresh run", "running", 10 * MIN);
    work("long run", "running", 30 * HOUR); // running long isn't a problem on its own
    work("side run", "running", 4 * HOUR, "side");
    work("broke", "failed", 2 * HOUR);
    work("old broke", "failed", 3 * DAY); // in attention (this week), not in the 24h grid
    work("done one", "done", HOUR);
    const q = work("asks", "needs_you", 30 * MIN);
    s.addNeeds(q, "triaging", "tri", "Which one?", ["a", "b"], []);
    const ap = work("approve me", "needs_you", 2 * DAY, "side");
    s.db.prepare("UPDATE needs SET created_at = ? WHERE id = ?").run(T0 - 2 * DAY, s.addNeeds(ap, "triaging", "tri", "Create it?", undefined, [{ connector: "tix", tool: "create", input: {}, summary: "Create" }]));

    const g = await call<WorkGrid>("work.grid");
    expect(g.stages).toEqual(["running", "needs_you", "failed"]);
    expect(g.totals).toEqual({ active: 5, needsYou: 2, failed24h: 1, done24h: 1 });
    const main = g.rows.find((r) => r.pipeline === "main")!;
    expect(main.cells.running).toMatchObject({ count: 2, oldestSince: T0 - 30 * HOUR, state: "normal" });
    expect(main.cells.failed).toMatchObject({ count: 1, state: "red" });
    expect(main.cells.needs_you).toMatchObject({ count: 1, state: "amber" });
    const side = g.rows.find((r) => r.pipeline === "side")!;
    expect(side.automation).toBe(true);
    expect(side.cells.running).toMatchObject({ count: 1, state: "normal" });
    expect(side.cells.needs_you.state).toBe("red"); // over a day

    const kinds = g.attention.map((a) => a.kind);
    expect(kinds.slice(0, 2).sort()).toEqual(["approvals", "failed"]); // the red ones first
    expect(kinds.sort()).toEqual(["approvals", "failed", "questions"]);
    expect(g.attention.find((a) => a.kind === "failed")!.items.map((i) => i.title).sort()).toEqual(["broke", "old broke"]);
    expect(g.attention.find((a) => a.kind === "questions")!.items[0]).toMatchObject({ title: "asks", detail: "Which one?" });
  });

  it("says nothing needs attention when all is well", async () => {
    const { call, work } = setup();
    work("fresh", "running", MIN);
    const g = await call<WorkGrid>("work.grid");
    expect(g.attention).toEqual([]);
    expect(g.rows.find((r) => r.pipeline === "main")!.cells.running.state).toBe("normal");
  });
});

describe("runs.list", () => {
  it("lists calls newest first with filters, and what's running now", async () => {
    const { e, s, clock, call, work } = setup();
    const id = work("w", "building", MIN);
    const rec = (o: Partial<Parameters<typeof s.recordAi>[0]>) =>
      s.recordAi({ kind: "ask", provider: "fa", durationMs: 100, ok: true, pipeline: "main", worker: "bld", workId: id, ...o } as Parameters<typeof s.recordAi>[0]);
    rec({ model: "m1", usage: { costUsd: 0.5, costSource: "vendor" } });
    clock.now += 1000;
    const run = e.runs.startStep({ workId: id, branchId: null, pipeline: "main", step: "bld", kind: "build", attempt: 1, version: null, input: {} });
    clock.now += 1000;
    rec({ stepRun: run, model: "m2", ok: false, error: "boom", reason: "Fake AI / m2 (first choice)", usage: { costUsd: 0.25, costSource: "api-equivalent" } });

    const all = await call<RunsList>("runs.list");
    expect(all.calls.map((c) => c.model)).toEqual(["m2", "m1"]);
    expect(all.calls[0]).toMatchObject({ providerName: "Fake AI", workTitle: "w", reason: "Fake AI / m2 (first choice)", cost_source: "api-equivalent", ok: 0 });
    expect(all.options).toEqual({ pipelines: ["main"], workers: ["bld"], models: ["m1", "m2"] });
    expect(all.running).toEqual([{ workId: id, title: "w", pipeline: "main", stage: "build", worker: "bld", startedAt: T0 + 1000, costSoFar: 0.25, calls: 1 }]);

    expect((await call<RunsList>("runs.list", { outcome: "ok" })).calls.map((c) => c.model)).toEqual(["m1"]);
    expect((await call<RunsList>("runs.list", { model: "m2" })).calls).toHaveLength(1);
    expect((await call<RunsList>("runs.list", { pipeline: "side" })).calls).toHaveLength(0);
    // Filters are values, never SQL.
    expect((await call<RunsList>("runs.list", { model: "m1' OR '1'='1" })).calls).toHaveLength(0);
  });
});

describe("usage.summary", () => {
  it("totals, compares with the previous period, buckets by day and breaks down", async () => {
    const { s, clock, call, work } = setup();
    const rec = (at: number, o: Partial<Parameters<typeof s.recordAi>[0]>) => {
      clock.now = at;
      s.recordAi({ kind: "ask", provider: "fa", durationMs: 10, ok: true, ...o } as Parameters<typeof s.recordAi>[0]);
    };
    const day0 = T0 - 3 * DAY - 12 * HOUR; // midnight UTC
    rec(day0 + HOUR, { pipeline: "main", model: "big", task: "build", usage: { costUsd: 1, inputTokens: 100, outputTokens: 10, costSource: "vendor" } });
    rec(day0 + DAY + HOUR, { pipeline: "main", model: "small", task: "understand", usage: { costUsd: 0.2, inputTokens: 50, costSource: "price" } });
    rec(day0 + DAY + 2 * HOUR, { pipeline: "side", model: "big", task: "build", usage: { costUsd: 3, costSource: "api-equivalent" } });
    rec(day0 + 2 * DAY, { pipeline: "side", model: "unpriced", task: "quick", usage: { inputTokens: 5 } }); // cost unknown
    rec(day0 - DAY, { pipeline: "main", model: "big", usage: { costUsd: 2, costSource: "vendor" } }); // the previous period
    clock.now = T0;
    const fin = work("finished", "done", 2 * DAY);
    work("still going", "building", 2 * DAY);
    // Everything the finished item cost counts toward "per completed item", even calls made
    // before the range began; it isn't the range's cost divided by items finished.
    s.db.prepare("UPDATE ai_calls SET work_id = ? WHERE model IN ('big', 'small') AND pipeline = 'main'").run(fin);

    const u = await call<UsageSummary>("usage.summary", { from: day0, to: day0 + 3 * DAY, by: "model", stack: "pipeline", compare: "previous", tzOffsetMin: 0 });
    expect(u.totals).toMatchObject({ cost: 4.2, apiEquivalent: 3, unknownCost: 1, runs: 4, tokens: 165, completed: 1, medianCost: 1 });
    expect(u.totals.avgCost).toBeCloseTo(1.4);
    expect(u.totals.costPerCompleted).toBeCloseTo(3.2);
    expect(u.compare).toMatchObject({ from: day0 - 3 * DAY, to: day0, totals: { cost: 2, runs: 1 } });
    expect(u.series.bucket).toBe("day");
    expect(u.series.points).toHaveLength(3);
    expect(u.series.keys).toEqual(["side", "main"]);
    expect(u.series.points[1]!.values).toEqual({ main: 0.2, side: 3 });
    expect(u.breakdown.map((b) => [b.key, b.runs])).toEqual([
      ["big", 2],
      ["small", 1],
      ["unpriced", 1],
    ]);
    expect(u.breakdown.find((b) => b.key === "unpriced")!.unknownCost).toBe(1);

    const hours = await call<UsageSummary>("usage.summary", { from: day0, to: day0 + DAY, by: "task" });
    expect(hours.series.bucket).toBe("hour");
    expect(hours.series.points).toHaveLength(24);
    expect(hours.compare).toBeNull();
    expect(hours.providers).toBeUndefined();

    const p = (await call<UsageSummary>("usage.summary", { from: day0, to: day0 + 3 * DAY, compare: "previous", tzOffsetMin: 0, providers: true })).providers!;
    expect(p.series.keys).toEqual(["fa"]);
    expect(p.rows).toHaveLength(1);
    expect(p.rows[0]).toMatchObject({ key: "fa", label: "Fake AI", apiEquivalent: 3, unknownCost: 1, tokens: 165, runs: 4, prev: { cost: 2, runs: 1, avgCost: 2 } });
    expect(p.rows[0]!.cost).toBeCloseTo(4.2);
    expect(p.rows[0]!.models.map((m) => [m.model, m.runs])).toEqual([
      ["big", 2],
      ["small", 1],
      ["unpriced", 1],
    ]);
  });

  it("refuses a bad range or grouping", async () => {
    const { table } = setup();
    expect(await dispatch(table, "usage.summary", { from: 10, to: 5 }, { origin: "ui" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
    expect(await dispatch(table, "usage.summary", { from: 1, to: 5, by: "cost_usd; DROP TABLE work" }, { origin: "ui" })).toMatchObject({ ok: false, error: { code: "bad_args" } });
  });
});

describe("module.list types", () => {
  it("gives each module's config as JSON Schema and its secrets' names", async () => {
    const { call } = setup();
    const r = await call<{ types: { kind: string; name: string; secrets: string[]; schema: any; step?: string }[] }>("module.list");
    const t = r.types.find((x) => x.name === "fake-tickets")!;
    expect(t).toMatchObject({ kind: "connector", secrets: ["apiKey"] });
    expect(t.schema.properties.url).toMatchObject({ type: "string", description: "Where the tickets are" });
    expect(t.schema.required).toEqual(["url"]); // input side: defaults are optional
    expect(r.types.find((x) => x.name === "fake-sorter")).toMatchObject({ kind: "function", step: "decision", outputs: ["a", "b"], schema: null });
  });
});

describe("models.set-routing off", () => {
  it("turns a task kind off (None), and clearing goes back to the default", async () => {
    const { e, call } = setup();
    await call("models.set-routing", { task: "image", off: true });
    expect((await call<{ routing: Record<string, unknown[]> }>("models.routing")).routing).toEqual({ image: [] });
    await expect(e.ai.image({}, { prompt: "a cat" }, { task: "image" })).rejects.toThrow(/turned off/);
    // Other tasks still use the default provider.
    expect(e.ai.candidates("understand")).toEqual([{ provider: "fa" }]);
    await call("models.set-routing", { task: "image", choices: [] });
    expect((await call<{ routing: Record<string, unknown[]> }>("models.routing")).routing).toEqual({});
    expect(e.ai.candidates("image")).toEqual([{ provider: "fa" }]);
  });
});

describe("work.list paging and project", () => {
  function two() {
    const t = setup();
    const { s } = t;
    s.putConfig("project", { id: "pa", name: "A" });
    s.putConfig("project", { id: "pb", name: "B" });
    s.putConfig("project", { id: "empty", name: "Empty" });
    s.putConfig("pipeline", PipelineConfig.parse({ id: "a1", name: "A1", project: "pa" }));
    s.putConfig("pipeline", PipelineConfig.parse({ id: "b1", name: "B1", project: "pb" }));
    const ids = { a: [] as number[], b: [] as number[], none: [] as number[] };
    for (let i = 0; i < 3; i++) {
      ids.a.push(t.work(`a${i}`, i === 0 ? "done" : "building", 0, "a1"));
      ids.b.push(t.work(`b${i}`, "building", 0, "b1"));
    }
    ids.none.push(t.work("n", "building", 0, "main"));
    const ledger = async (args: unknown) => {
      const r = await dispatch({ ...t.table, ...workCommands({ engine: t.e }) }, "work.ledger", args, { origin: "ui" });
      if (!r.ok) throw new Error(r.error.message);
      return (r.result as { id: number }[]).map((x) => x.id);
    };
    const list = async (args: unknown) => (await t.call<{ id: number }[]>("work.list", args)).map((x) => x.id);
    return { ...t, ids, ledger, list };
  }

  it("limits to the newest N, newest first", async () => {
    const { list, ids } = two();
    const all = await list({});
    expect(all).toHaveLength(7);
    expect(all).toEqual([...all].sort((x, y) => y - x));
    expect(await list({ limit: 3 })).toEqual(all.slice(0, 3));
    expect(await list({ limit: 8 })).toHaveLength(7);
    expect(ids.none).toHaveLength(1);
  });

  it("filters by project", async () => {
    const { list, ids } = two();
    expect(await list({ project: "pa" })).toEqual([...ids.a].reverse());
    expect(await list({ project: "pb", limit: 2 })).toEqual([...ids.b].reverse().slice(0, 2));
    expect(await list({ project: "empty" })).toEqual([]);
    expect(await list({ project: "pa", pipeline: "b1" })).toEqual([]);
    expect(await list({ project: "pa", pipeline: "a1" })).toEqual([...ids.a].reverse());
  });

  it("active returns only items that aren't final", async () => {
    const { list, ids } = two();
    const act = await list({ active: true, project: "pa" });
    expect(act.sort()).toEqual(ids.a.slice(1));
  });

  it("work.ledger matches work.list for the same project, limit and active", async () => {
    const { list, ledger } = two();
    for (const args of [{ project: "pa" }, { project: "pb", limit: 2 }, { project: "empty" }, { active: true }, { project: "pa", active: true }]) {
      expect(await ledger(args)).toEqual(await list(args));
    }
  });
});

describe("work.list", () => {
  it("includes when the item entered its stage", async () => {
    const { call, work } = setup();
    work("a", "building", HOUR);
    const [w] = await call<{ stageSince: number; createdAt: number }[]>("work.list");
    expect(w!.stageSince).toBe(T0 - HOUR);
  });

  const mk = (s: ReturnType<typeof setup>["s"], pipeline: string, title: string, ref: string, data?: unknown, url?: string) =>
    s.createWork({ pipeline, origin: { connector: "github", ref, url, data }, title, triageWorker: "" });

  it("returns the reference and filters by it across the whole history", async () => {
    const { call, s, e, table } = setup();
    const a = mk(s, "main", "old", "o/r#1234", { kind: "issue", number: 1234 }, "https://x/1234");
    mk(s, "main", "other", "o/r#12345", { kind: "issue", number: 12345 });
    mk(s, "main", "sched", "daily@170000");
    const b = mk(s, "side", "pr", "o/r#7", { kind: "pr", number: 7 });
    s.addLink(b, { connector: "github", ref: "o/r#1234", role: "related" } as never);
    const rel = mk(s, "main", "rel", "o/r/releases/9", { kind: "release", tag: "v1.2.3" });
    const all = await call<{ id: number; ref: { label: string; url?: string } | null }[]>("work.list");
    expect(all.find((x) => x.id === a)!.ref).toMatchObject({ label: "#1234", url: "https://x/1234" });
    expect(all.filter((x) => x.ref === null)).toHaveLength(1);
    // limit 2 would hide the oldest item, but the filter runs first.
    const found = await call<{ id: number }[]>("work.list", { ref: "#1234", limit: 2 });
    expect(found.map((x) => x.id).sort()).toEqual([a, b].sort());
    expect((await call<{ id: number }[]>("work.list", { ref: "v1.2.3" })).map((x) => x.id)).toEqual([rel]);
    expect((await call<{ id: number }[]>("work.list", { ref: "1234", pipeline: "side" })).map((x) => x.id)).toEqual([b]);
    // A Night Shift id is not a reference; wildcards mean nothing.
    expect(await call("work.list", { ref: "2" })).toHaveLength(0);
    expect(await call("work.list", { ref: "%" })).toHaveLength(0);
    expect(await call("work.list", { ref: "12_4" })).toHaveLength(0);
    const led = await dispatch({ ...table, ...workCommands({ engine: e }) }, "work.ledger", { ref: "1234" }, { origin: "ui" });
    expect(led.ok && (led.result as { id: number }[]).map((x) => x.id).sort()).toEqual([a, b].sort());
  });

  it("survives a row with invalid links JSON", async () => {
    const { call, s } = setup();
    const a = mk(s, "main", "x", "o/r#5", { number: 5 });
    s.db.prepare("UPDATE work SET links = 'not json', origin_data = '{bad' WHERE id = ?").run(a);
    expect(await call("work.list", { ref: "99" })).toHaveLength(0);
    expect((await call<{ id: number }[]>("work.list", { ref: "5" })).map((x) => x.id)).toEqual([a]);
  });

  it("needs.list returns the work reference", async () => {
    const { call, s } = setup();
    const a = mk(s, "main", "x", "o/r#5", { number: 5 });
    s.db.prepare("INSERT INTO needs (work_id, stage, worker, question, status, created_at) VALUES (?, 'needs_you', 'approval:x', 'ok?', 'open', ?)").run(a, T0);
    const [n] = await call<{ workRef: { label: string } | null }[]>("needs.list");
    expect(n!.workRef?.label).toBe("#5");
  });
});
