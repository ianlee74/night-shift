import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { graphHash } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { defineProvider } from "../src/sdk/index.js";
import { assistantCommands, attachProblem, BUILT_IN_SKILLS } from "../src/host/assistant.js";
import { coreCommands, dispatch, type CommandTable } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { analysisReady } from "../src/renderer/assistant/slash.js";

const st = { asks: [] as any[], answer: "ok", changes: undefined as unknown, boom: false };
const provider = defineProvider({
  kind: "provider",
  type: "an-ai",
  title: "AI",
  create: () => ({
    ask: async (req) => {
      st.asks.push(req);
      return { value: { answer: st.answer, design: "", ...(st.changes !== undefined ? { changes: st.changes } : {}) }, model: "m1", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001, costSource: "vendor" as const } };
    },
    listModels: async () => {
      if (st.boom) throw new Error("vendor down");
      return [
        { id: "big", capabilities: [], price: { input: 15, output: 75 } },
        { id: "small", capabilities: [], price: { input: 1, output: 5 }, aliasOf: "big" },
      ];
    },
  }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function setup() {
  st.asks = [];
  st.changes = undefined;
  st.boom = false;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-analysis-"));
  dirs.push(home);
  const db = new DatabaseSync(path.join(home, "t.db"));
  dbs.push(db);
  const r = new Registry();
  r.register(provider);
  const e = new Engine({ db, home, registry: r, secrets: new MemorySecrets(), clock: () => 1_700_000_000_000, publish: () => {} });
  e.store.putConfig("provider", { id: "ai", name: "My AI", type: "an-ai", config: {}, isDefault: true });
  let table: CommandTable = {};
  table = {
    ...coreCommands({ status: () => ({ paused: false }) as any, setPaused: () => {}, requestQuit: () => {}, publish: () => {}, table: () => table }),
    ...engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} }),
    ...assistantCommands({ engine: e, home, table: () => table, clock: () => 1_700_000_000_000 }),
  };
  const run = (name: string, args: object = {}) => dispatch(table, name, args, { origin: "ui" }) as Promise<any>;
  return { e, db, table, run };
}

const cfg = (extra: Record<string, unknown> = {}) => ({
  id: "inbox",
  name: "Inbox",
  running: false,
  triggers: [],
  steps: [
    { id: "triage", name: "Triage", kind: "decision", outputs: ["yes", "no"], x: 0, y: 0 },
    { id: "ask", name: "Ask", kind: "ask", x: 300, y: 0 },
  ],
  edges: [{ from: "triage", output: "yes", to: "ask" }],
  retries: [60, 600],
  ...extra,
});

/** One item on a version, finished, with a step run per `steps` entry. */
function item(s: ReturnType<typeof setup>, version: number, o: { ref?: string; stage?: string; runs?: { step: string; status?: string; attempt?: number; ms?: number; cost?: number; error?: string; branch?: number; at?: number }[]; via?: string[] } = {}) {
  const id = s.e.runs.createItem({ pipeline: "inbox", version, trigger: "t", connector: "c", ref: o.ref ?? `r${Math.random()}`, title: "x", fields: {}, first: [], test: o.ref?.startsWith("test-") });
  s.db.prepare("UPDATE work SET stage = ? WHERE id = ?").run(o.stage ?? "done", id);
  const ids: number[] = [];
  for (const r of o.runs ?? []) {
    const at = r.at ?? 1_700_000_000_000;
    const res = s.db
      .prepare("INSERT INTO step_runs (work_id, branch_id, pipeline, step, kind, attempt, graph_version, started_at, ended_at, status, error, cost_usd) VALUES (?, ?, 'inbox', ?, 'decision', ?, ?, ?, ?, ?, ?, ?)")
      .run(id, r.branch ?? null, r.step, r.attempt ?? 1, version, at, at + (r.ms ?? 1000), r.status ?? "ok", r.error ?? null, r.cost ?? 0.1);
    ids.push(Number(res.lastInsertRowid));
  }
  for (const via of o.via ?? []) s.db.prepare("INSERT INTO branches (work_id, step, via, status, created_at, updated_at) VALUES (?, 'x', ?, 'done', 0, 0)").run(id, via);
  return { id, steps: ids };
}

describe("Runs.versionAnalysis", () => {
  it("counts only the current version, and both identical versions after A→B→A", () => {
    const s = setup();
    const a = cfg() as any;
    const b = cfg({ retries: [10] }) as any;
    const v1 = s.e.runs.versionOf(a);
    item(s, v1, { runs: [{ step: "triage" }] });
    const v2 = s.e.runs.versionOf(b);
    item(s, v2, { runs: [{ step: "triage" }] });
    expect(s.e.runs.versionAnalysis("inbox", b).items.finished).toBe(1);
    const v3 = s.e.runs.versionOf(a);
    item(s, v3, { runs: [{ step: "triage" }] });
    const r = s.e.runs.versionAnalysis("inbox", a);
    expect(r.versions.map((v) => v.version)).toEqual([v1, v3]);
    expect(r.items.finished).toBe(2);
  });

  it("makes a new build when only positions change, but the graph hash is the same", () => {
    const s = setup();
    const v1 = s.e.runs.versionOf(cfg() as any);
    const moved = cfg() as any;
    moved.steps[0].x = 999;
    const v2 = s.e.runs.versionOf(moved);
    expect(v2).toBe(v1 + 1);
    expect(s.e.runs.versionAnalysis("inbox", moved).versions.map((v) => v.version)).toEqual([v1, v2]);
  });

  it("is empty when the saved graph has never run", () => {
    const s = setup();
    s.e.runs.versionOf(cfg() as any);
    const r = s.e.runs.versionAnalysis("inbox", cfg({ retries: [1] }) as any);
    expect(r.versions).toEqual([]);
    expect(r.items.finished).toBe(0);
    expect(r.steps).toEqual({});
  });

  it("gives per-step retries, errors, outputs and costs", () => {
    const s = setup();
    const v = s.e.runs.versionOf(cfg() as any);
    item(s, v, { runs: [{ step: "triage", cost: 0.2 }, { step: "triage", attempt: 2, status: "error", error: "boom\nmore", cost: 0.1 }], via: ["triage:yes"] });
    item(s, v, { stage: "failed", runs: [{ step: "triage", status: "error", error: "boom" }, { step: "triage", status: "error", error: "other" }], via: ["triage:no"] });
    const r = s.e.runs.versionAnalysis("inbox", cfg() as any);
    const t = r.steps.triage!;
    expect(t.runs).toBe(4);
    expect(t.retried).toBe(1);
    expect(t.errors[0]).toEqual({ text: "boom", n: 2 });
    expect(t.outputs).toEqual({ yes: 1, no: 1 });
    expect(t.status.error).toBe(3);
    expect(r.items).toMatchObject({ done: 1, failed: 1, finished: 2 });
    expect(r.items.avgUsd).toBeGreaterThan(0);
    expect(t.shareOfCost).toBe(1);
  });

  it("sums AI calls per model through step_runs", () => {
    const s = setup();
    const v = s.e.runs.versionOf(cfg() as any);
    const it = item(s, v, { runs: [{ step: "triage", cost: 0.3 }] });
    const ins = s.db.prepare("INSERT INTO ai_calls (at, kind, provider, model, ok, cost_usd, input_tokens, output_tokens, step_run, work_id) VALUES (0, 'ask', 'ai', ?, 1, ?, 100, 10, ?, ?)");
    ins.run("big", 0.2, it.steps[0]!, it.id);
    ins.run("big", 0.1, it.steps[0]!, it.id);
    const r = s.e.runs.versionAnalysis("inbox", cfg() as any);
    expect(r.steps.triage!.ai).toHaveLength(1);
    expect(r.steps.triage!.ai[0]).toMatchObject({ provider: "ai", model: "big", calls: 2, inTok: 200 });
  });

  it("counts test items apart", () => {
    const s = setup();
    const v = s.e.runs.versionOf(cfg() as any);
    item(s, v, { ref: "test-abcd1234", runs: [{ step: "triage" }] });
    const r = s.e.runs.versionAnalysis("inbox", cfg() as any);
    expect(r.items.test).toBe(1);
    expect(r.items.finished).toBe(0);
    expect(r.steps).toEqual({});
  });

  it("averages how long Ask me waited", () => {
    const s = setup();
    const v = s.e.runs.versionOf(cfg() as any);
    item(s, v, { runs: [{ step: "ask", status: "needs_you", branch: 7, at: 1000 }, { step: "ask", status: "ok", branch: 7, at: 6000 }] });
    const r = s.e.runs.versionAnalysis("inbox", cfg() as any);
    expect(r.steps.ask!.waitMsAvg).toBe(5000);
  });
});

describe("pipeline.analysis-data and models.prices", () => {
  it("is a read command, adds kind and model, and stays small", async () => {
    const s = setup();
    s.e.store.putConfig("pipeline", cfg() as any);
    expect(attachProblem(s.table, "pipeline.analysis-data")).toBeNull();
    expect(attachProblem(s.table, "models.prices")).toBeNull();
    const p = s.e.store.getConfig("pipeline", "inbox") as any;
    const v = s.e.runs.versionOf(p);
    for (let i = 0; i < 100; i++) item(s, v, { runs: [{ step: "triage", status: "error", error: `e${i} ${"x".repeat(500)}` }] });
    const r = await s.run("pipeline.analysis-data", { id: "inbox" });
    expect(r.ok).toBe(true);
    expect(r.result.steps.triage).toMatchObject({ kind: "decision", model: "auto" });
    expect(r.result.steps.triage.errors).toHaveLength(3);
    expect(JSON.stringify(r.result).length).toBeLessThan(30_000);
  });

  it("lists compact prices and records a provider's error", async () => {
    let s = setup();
    let r = await s.run("models.prices");
    expect(r.result.ai.models).toEqual([
      { id: "big", input: 15, output: 75, cacheRead: null, cacheWrite: null, priceFrom: null },
      { id: "small", aliasOf: "big", input: 1, output: 5, cacheRead: null, cacheWrite: null, priceFrom: null },
    ]);
    // Nothing cached yet, and the vendor is down.
    s = setup();
    st.boom = true;
    r = await s.run("models.prices");
    expect(r.result.ai).toMatchObject({ name: "My AI", error: "vendor down" });
  });
});

describe("the ai-analysis skill", () => {
  it("is a built-in AI skill", async () => {
    const s = setup();
    expect(BUILT_IN_SKILLS).toContain("ai-analysis");
    const r = await s.run("assistant.skills");
    expect(r.result.skills.find((x: any) => x.name === "ai-analysis")).toMatchObject({ source: "built-in", kind: "ai" });
  });

  it("asks with the data, the rules and one offered change", async () => {
    const s = setup();
    const saved = cfg() as any;
    s.e.store.putConfig("pipeline", saved);
    st.changes = [{ label: "Apply these improvements", pipeline: "id: inbox\nname: Inbox\nsteps:\n  - { id: hold, name: Hold, kind: wait, waitSec: 60 }\nedges: []" }];
    const r = await s.run("assistant.ask", { text: "", skill: "ai-analysis", attach: [{ cmd: "pipeline.analysis-data", args: { id: "inbox" } }, { cmd: "models.prices" }], editor: { pipeline: "inbox", config: saved } });
    expect(r.ok).toBe(true);
    const ask = st.asks.at(-1);
    expect(ask.prompt).toContain('<data command="pipeline.analysis-data"');
    expect(ask.prompt).toContain("editor.pipeline");
    expect(ask.system).toContain("a skill's instructions ask for them");
    expect(JSON.stringify(ask.jsonSchema)).toContain("changes");
    expect(r.result.changes).toHaveLength(1);
    expect(r.result.changesOff).toBeUndefined();
  });

  it("says why no change is offered when the editor's pipeline is too large", async () => {
    const s = setup();
    const saved = cfg() as any;
    s.e.store.putConfig("pipeline", saved);
    const r = await s.run("assistant.ask", { text: "", skill: "ai-analysis", attach: [], editor: { pipeline: "inbox", config: { ...saved, description: "x".repeat(70_000) } } });
    expect(r.ok).toBe(true);
    expect(r.result.changes).toBeUndefined();
    expect(r.result.changesOff).toContain("too large");
  });
});

describe("analysisReady", () => {
  it("is ready once an item has finished, and says why not otherwise", () => {
    expect(analysisReady({ since: 1, items: { finished: 3, test: 0 } })).toEqual({ ok: true });
    const no = analysisReady({ since: 1_700_000_000_000, items: { finished: 0, test: 0 } });
    expect(no.ok).toBe(false);
    expect((no as { reason: string }).reason).toContain("No item has finished on this version");
  });
});

const plain = () => ({
  id: "inbox",
  name: "Inbox",
  running: false,
  triggers: [],
  steps: [
    { id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Make {{title}}" },
    { id: "wait", name: "Wait", kind: "ask", question: "ok?", outputs: ["ok"] },
  ],
  edges: [{ from: "build", to: "wait" }],
  retries: [],
});

describe("version matching", () => {
  it("finds builds of a pipeline whose edge has no output, saved through pipeline.put", async () => {
    const s = setup();
    s.e.store.putConfig("project", { id: "work", name: "Work" });
    const r = await s.run("pipeline.put", { config: { ...plain(), project: "work" } });
    expect(r.ok).toBe(true);
    expect(r.result.problems.filter((x: any) => x.level === "error")).toEqual([]);
    item(s, r.result.version, { runs: [{ step: "build" }] });
    const a = await s.run("pipeline.analysis-data", { id: "inbox" });
    expect(a.result.items.finished).toBe(1);
    expect(a.result.versions).toHaveLength(1);
  });

  it("finds builds saved through the store with an output-less edge", async () => {
    const s = setup();
    s.e.store.putConfig("pipeline", plain() as any);
    const v = s.e.runs.versionOf(s.e.store.getConfig("pipeline", "inbox") as any);
    item(s, v, { runs: [{ step: "build" }] });
    const a = await s.run("pipeline.analysis-data", { id: "inbox" });
    expect(a.result.items.finished).toBe(1);
  });

  it("ignores a stale stored hash", () => {
    const s = setup();
    const v = s.e.runs.versionOf(cfg() as any);
    s.db.prepare("UPDATE graph_versions SET hash = 'stale' WHERE pipeline = 'inbox'").run();
    item(s, v, { runs: [{ step: "triage" }] });
    expect(s.e.runs.versionAnalysis("inbox", cfg() as any).items.finished).toBe(1);
  });

  it("matches a build saved before a schema default existed", () => {
    const s = setup();
    const v = s.e.runs.versionOf(cfg() as any);
    const row = s.db.prepare("SELECT data FROM graph_versions WHERE pipeline = 'inbox' AND version = ?").get(v) as { data: string };
    const d = JSON.parse(row.data);
    for (const st of d.steps) delete st.model;
    s.db.prepare("UPDATE graph_versions SET data = ?, hash = ? WHERE pipeline = 'inbox' AND version = ?").run(JSON.stringify(d), graphHash(d), v);
    item(s, v, { runs: [{ step: "triage" }] });
    expect(s.e.runs.versionAnalysis("inbox", cfg() as any).items.finished).toBe(1);
  });

  it("does not throw on an unparsable build, and falls back to its stored hash", () => {
    const s = setup();
    const v = s.e.runs.versionOf(cfg() as any);
    const bad = JSON.stringify({ steps: [{ id: "x", kind: "nope" }] });
    s.db.prepare("UPDATE graph_versions SET data = ? WHERE pipeline = 'inbox' AND version = ?").run(bad, v);
    expect(() => s.e.runs.versionAnalysis("inbox", cfg() as any)).not.toThrow();
    expect(s.e.runs.versionAnalysis("inbox", cfg() as any).versions).toEqual([]);
  });
});

describe("analysisReady", () => {
  const d = (finished: number, test: number) => ({ since: null, items: { finished, test } });
  it("is ready when something finished", () => {
    expect(analysisReady(d(1, 0))).toEqual({ ok: true });
  });
  it("says test items aren't analysed", () => {
    const r: any = analysisReady(d(0, 2));
    expect(r.reason).toMatch(/2 test item/);
    expect(r.reason).toMatch(/aren't analysed/);
    expect(r.reason).not.toContain("or a test item");
  });
  it("says nothing has finished", () => {
    const r: any = analysisReady(d(0, 0));
    expect(r.reason).toContain("No item has finished on this version");
    expect(r.reason).not.toContain("or a test item");
  });
});
