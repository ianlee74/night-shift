import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { coreCommands, dispatch, type CommandTable } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-vtrend-"));
  dirs.push(home);
  const db = new DatabaseSync(path.join(home, "t.db"));
  dbs.push(db);
  const e = new Engine({ db, home, registry: new Registry(), secrets: new MemorySecrets(), clock: () => 1_700_000_000_000, publish: () => {} });
  e.store.putConfig("project", { id: "pj", name: "Project" });
  let table: CommandTable = {};
  table = {
    ...coreCommands({ status: () => ({ paused: false }) as any, setPaused: () => {}, requestQuit: () => {}, publish: () => {}, table: () => table }),
    ...engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} }),
  };
  const run = async (name: string, args: object = {}) => {
    const r = (await dispatch(table, name, args, { origin: "ui" })) as any;
    if (!r.ok) throw new Error(r.error?.message ?? "failed");
    return r.result;
  };
  return { e, db, run };
}

const cfg = (extra: Record<string, unknown> = {}) => ({
  id: "inbox",
  name: "Inbox",
  project: "pj",
  running: false,
  triggers: [],
  steps: [
    { id: "triage", name: "Triage", kind: "decision", method: "ai", prompt: "{{title}}", outputs: ["yes", "no"], x: 0, y: 0 },
    { id: "ask", name: "Ask", kind: "ask", question: "ok?", x: 300, y: 0 },
  ],
  edges: [{ from: "triage", output: "yes", to: "ask" }],
  retries: [60],
  ...extra,
});

let n = 0;
function add(s: ReturnType<typeof setup>, version: number, o: { cost?: number; ms?: number; stage?: string; ref?: string } = {}) {
  const ref = o.ref ?? `r${++n}`;
  const id = s.e.runs.createItem({ pipeline: "inbox", version, trigger: "t", connector: "c", ref, title: "x", fields: {}, first: [], test: ref.startsWith("test-") });
  s.db.prepare("UPDATE work SET stage = ? WHERE id = ?").run(o.stage ?? "done", id);
  s.db.prepare("INSERT INTO step_runs (work_id, pipeline, step, kind, attempt, graph_version, started_at, ended_at, status, cost_usd) VALUES (?, 'inbox', 'triage', 'decision', 1, ?, 1000, ?, 'ok', 0)").run(id, version, 1000 + (o.ms ?? 2000));
  s.db.prepare("INSERT INTO ai_calls (at, kind, provider, ok, cost_usd, work_id) VALUES (0, 'ask', 'ai', 1, ?, ?)").run(o.cost ?? 0.1, id);
  return id;
}

async function twoBuilds(s: ReturnType<typeof setup>) {
  await s.run("pipeline.put", { config: cfg() });
  await s.run("pipeline.version-raise", { id: "inbox", part: "minor" });
}

describe("pipeline.overview trend", () => {
  it("is null for a fresh pipeline and filled after two builds with finished items", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    expect((await s.run("pipeline.overview"))[0].trend).toBeNull();
    await s.run("pipeline.version-raise", { id: "inbox", part: "minor" });
    add(s, 1, { cost: 0.1 });
    add(s, 2, { cost: 0.2 });
    const row = (await s.run("pipeline.overview"))[0];
    expect(row.trend.current.label).toBe("1.1.2");
    expect(row.trend.previous.label).toBe("1.0.1");
  });
});

describe("RunStore.versionTrend", () => {
  it("is null with no build and with one build", async () => {
    const s = setup();
    expect(s.e.runs.versionTrend("inbox")).toBeNull();
    await s.run("pipeline.put", { config: cfg() });
    add(s, 1);
    expect(s.e.runs.versionTrend("inbox")).toBeNull();
  });

  it("averages the current and previous build, with labels", async () => {
    const s = setup();
    await twoBuilds(s);
    add(s, 1, { cost: 0.1, ms: 1000 });
    add(s, 1, { cost: 0.3, ms: 3000 });
    add(s, 2, { cost: 0.5, ms: 4000 });
    const t = s.e.runs.versionTrend("inbox")!;
    expect(t.previous).toMatchObject({ label: "1.0.1", finished: 2 });
    expect(t.previous.avgUsd).toBeCloseTo(0.2);
    expect(t.previous.avgMs).toBeCloseTo(2000);
    expect(t.current).toMatchObject({ label: "1.1.2", finished: 1 });
    expect(t.current.avgUsd).toBeCloseTo(0.5);
    expect(t.current.avgMs).toBeCloseTo(4000);
  });

  it("leaves out test items and unfinished items", async () => {
    const s = setup();
    await twoBuilds(s);
    add(s, 1, { cost: 0.1 });
    add(s, 1, { cost: 9, ref: "test-1" });
    add(s, 2, { cost: 0.2 });
    add(s, 2, { cost: 9, stage: "running" });
    add(s, 2, { cost: 9, stage: "needs_you" });
    add(s, 2, { cost: 9, stage: "cancelled" });
    const t = s.e.runs.versionTrend("inbox")!;
    expect(t.previous.finished).toBe(1);
    expect(t.current.finished).toBe(1);
    expect(t.current.avgUsd).toBeCloseTo(0.2);
  });

  it("skips a previous build with no finished non-test items", async () => {
    const s = setup();
    await twoBuilds(s);
    await s.run("pipeline.version-raise", { id: "inbox", part: "minor" });
    add(s, 1, { cost: 0.1 });
    add(s, 2, { cost: 9, ref: "test-2" });
    add(s, 3, { cost: 0.2 });
    const t = s.e.runs.versionTrend("inbox")!;
    expect(t.previous.label).toBe("1.0.1");
    expect(t.current.label).toBe("1.2.3");
  });

  it("is null when the current build has no finished items, or no earlier build has any", async () => {
    const s = setup();
    await twoBuilds(s);
    add(s, 1);
    expect(s.e.runs.versionTrend("inbox")).toBeNull();
    add(s, 2, { stage: "running" });
    expect(s.e.runs.versionTrend("inbox")).toBeNull();
    const s2 = setup();
    await twoBuilds(s2);
    add(s2, 2);
    expect(s2.e.runs.versionTrend("inbox")).toBeNull();
  });

  it("matches overview() per-item figures for a single build's items", async () => {
    const s = setup();
    await twoBuilds(s);
    add(s, 1, { cost: 0.1 });
    add(s, 2, { cost: 0.2, ms: 1500 });
    add(s, 2, { cost: 0.4, ms: 2500 });
    const o = s.e.runs.overview("inbox");
    const t = s.e.runs.versionTrend("inbox")!;
    // Overview covers both builds (3 items); the current build alone is the last two.
    expect(o.finished).toBe(3);
    expect(t.current.avgUsd).toBeCloseTo(0.3);
    expect(t.current.avgMs).toBeCloseTo(2000);
    // With a single version's items, the formulas agree.
    const s2 = setup();
    await s2.run("pipeline.put", { config: cfg() });
    add(s2, 1, { cost: 0.2, ms: 1500 });
    add(s2, 1, { cost: 0.4, ms: 2500 });
    const o2 = s2.e.runs.overview("inbox");
    expect(o2.avgUsd).toBeCloseTo(0.3);
    expect(o2.avgMs).toBeCloseTo(2000);
  });
});
