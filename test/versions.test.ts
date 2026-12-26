import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { stringify } from "yaml";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { graphHash, parseVersion, stepHash } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { MIGRATIONS } from "../src/core/store.js";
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
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-versions-"));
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
    { id: "triage", name: "Triage", kind: "decision", method: "ai", prompt: "{title}", outputs: ["yes", "no"], x: 0, y: 0 },
    { id: "ask", name: "Ask", kind: "ask", question: "ok?", x: 300, y: 0 },
  ],
  edges: [{ from: "triage", output: "yes", to: "ask" }],
  retries: [60],
  ...extra,
});

const rows = (s: ReturnType<typeof setup>, pipeline = "inbox") => s.db.prepare("SELECT * FROM graph_versions WHERE pipeline = ? ORDER BY version").all(pipeline) as any[];

describe("pipeline versions", () => {
  it("numbers saves: first is 1.0.1, an unchanged save adds nothing, a moved box adds a build with the same hash", async () => {
    const s = setup();
    expect((await s.run("pipeline.put", { config: cfg() })).label).toBe("1.0.1");
    expect((await s.run("pipeline.put", { config: cfg() })).label).toBe("1.0.1");
    const moved = cfg() as any;
    moved.steps[0].x = 50;
    expect((await s.run("pipeline.put", { config: moved })).label).toBe("1.0.2");
    const r = rows(s);
    expect(r).toHaveLength(2);
    expect(r[0].hash).toBe(r[1].hash);
    expect(r.map((x) => x.source)).toEqual(["save", "save"]);
  });

  it("a description-only change is a new build with the same graph hash", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    const c = cfg() as any;
    c.steps[0].description = "Decides whether it is a bug.";
    expect((await s.run("pipeline.put", { config: c })).label).toBe("1.0.2");
    const r = rows(s);
    expect(r[0].hash).toBe(r[1].hash);
    expect(stepHash(c.steps[0])).toBe(stepHash({ ...c.steps[0], description: undefined }));
  });

  it("start and stop make no build, and an item started after a save adds none", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    s.e.store.putConfig("pipeline", { ...s.e.store.getConfig("pipeline", "inbox")!, running: true });
    await s.run("pipeline.stop", { id: "inbox" });
    expect(rows(s)).toHaveLength(1);
    expect(s.e.runs.versionOf(s.e.store.getConfig("pipeline", "inbox")!)).toBe(1);
    expect(rows(s)).toHaveLength(1);
  });

  it("raises minor and major, and the next save keeps the numbers", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    expect((await s.run("pipeline.version-raise", { id: "inbox", part: "minor", note: "tuned" })).label).toBe("1.1.2");
    const moved = cfg() as any;
    moved.steps[0].x = 50;
    expect((await s.run("pipeline.put", { config: moved })).label).toBe("1.1.3");
    expect((await s.run("pipeline.version-raise", { id: "inbox", part: "major" })).label).toBe("2.0.4");
    const list = await s.run("pipeline.versions", { id: "inbox" });
    expect(list[0]).toMatchObject({ label: "2.0.4", current: true, source: "bump" });
    expect(list.find((v: any) => v.label === "1.1.2").note).toBe("tuned");
  });

  it("restores an old version as a new build, keeping id, project and running", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    await s.run("pipeline.put", { config: cfg({ retries: [10, 20] }) });
    const r = await s.run("pipeline.restore", { id: "inbox", version: "1.0.1" });
    expect(r.label).toBe("1.0.3");
    const now = s.e.store.getConfig("pipeline", "inbox")!;
    expect(now.retries).toEqual([60]);
    expect(now.project).toBe("pj");
    const last = rows(s).at(-1);
    expect(last.source).toBe("restore");
    expect(last.note).toBe("Restored from 1.0.1");
    expect(graphHash(JSON.parse(last.data))).toBe(rows(s)[0].hash);
  });

  it("an item in flight stays pinned across a restore", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    const id = s.e.runs.createItem({ pipeline: "inbox", version: 1, trigger: "t", connector: "c", ref: "r1", title: "x", fields: {}, first: [] });
    await s.run("pipeline.put", { config: cfg({ retries: [5] }) });
    await s.run("pipeline.restore", { id: "inbox", version: 1 });
    expect(s.e.store.work(id)!.graph_version).toBe(1);
    const list = await s.run("pipeline.versions", { id: "inbox" });
    expect(list.find((v: any) => v.version === 1).items).toBe(1);
  });

  it("pipeline.diff compares two saved versions, or one with what is saved, and writes nothing", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    await s.run("pipeline.put", { config: cfg({ retries: [10] }) });
    await s.run("pipeline.put", { config: cfg({ retries: [20] }) });
    const before = rows(s);
    const saved = s.e.store.getConfig("pipeline", "inbox");
    const d = await s.run("pipeline.diff", { id: "inbox", from: "1.0.1", to: 2 });
    expect(d).toMatchObject({ pipeline: { id: "inbox", name: "Inbox" }, from: { label: "1.0.1", current: false }, to: { label: "1.0.2", current: false }, status: "changed" });
    expect(d.changes).toEqual([{ change: "changed", what: "pipeline", fields: [{ field: "retries", before: [60], after: [10] }] }]);
    const now = await s.run("pipeline.diff", { id: "inbox", from: "1" });
    expect(now).toMatchObject({ to: { label: "1.0.3", current: true }, changes: [{ fields: [{ before: [60], after: [20] }] }] });
    await expect(s.run("pipeline.diff", { id: "inbox", from: "1.0.99" })).rejects.toThrow("inbox has no version 1.0.99.");
    await expect(s.run("pipeline.diff", { id: "inbox", from: "1.0.1", to: "1.3.2" })).rejects.toThrow("Version 1.3.2 doesn't exist: build 2 is 1.0.2.");
    expect(rows(s)).toEqual(before);
    expect(s.e.store.getConfig("pipeline", "inbox")).toEqual(saved);
    expect((await s.run("app.commands")).find((c: any) => c.name === "pipeline.diff").access).toBe("read");
  });

  it("parseVersion takes a label or a build and rejects the rest", async () => {
    expect(parseVersion("1.2.17")).toEqual({ major: 1, minor: 2, version: 17 });
    expect(parseVersion("17")).toEqual({ version: 17 });
    expect(parseVersion(17)).toEqual({ version: 17 });
    expect(parseVersion("x.y")).toBeUndefined();
    expect(parseVersion("0")).toBeUndefined();
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    await expect(s.run("pipeline.version", { id: "inbox", version: "2.0.1" })).rejects.toThrow();
    expect((await s.run("pipeline.version", { id: "inbox", version: "1.0.1" })).label).toBe("1.0.1");
  });

  it("import takes major and minor from the file; copy starts at 1.0.1 and skips used ids", async () => {
    const s = setup();
    const yaml = stringify({ nightShift: 2, pipelines: [cfg({ id: "imp", name: "Imp" })], versions: { imp: "3.1.9" } });
    await s.run("pipeline.import", { yaml });
    expect((await s.run("pipeline.versions", { id: "imp" }))[0].label).toBe("3.1.1");
    await s.run("pipeline.put", { config: cfg() });
    await s.run("pipeline.version-raise", { id: "inbox", part: "major" });
    const c = await s.run("pipeline.copy", { id: "inbox", project: "pj", name: "Inbox" });
    expect(c.id).toBe("inbox-2");
    expect((await s.run("pipeline.versions", { id: "inbox-2" }))[0].label).toBe("1.0.1");
    const ex = await s.run("pipeline.export", { id: "inbox" });
    expect(ex.yaml).toContain("versions:");
  });

  it("removing and re-creating an id continues its numbering", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    await s.run("pipeline.version-raise", { id: "inbox", part: "minor" });
    await s.run("pipeline.remove", { id: "inbox" });
    expect((await s.run("pipeline.put", { config: cfg() })).label).toBe("1.1.2");
    expect((await s.run("pipeline.put", { config: cfg({ retries: [1] }) })).label).toBe("1.1.3");
  });

  it("compares by build and by group; test items are left out; a group is its builds together", async () => {
    const s = setup();
    await s.run("pipeline.put", { config: cfg() });
    await s.run("pipeline.version-raise", { id: "inbox", part: "minor" });
    const add = (version: number, ref: string, cost: number) => {
      const id = s.e.runs.createItem({ pipeline: "inbox", version, trigger: "t", connector: "c", ref, title: "x", fields: {}, first: [], test: ref.startsWith("test-") });
      s.db.prepare("UPDATE work SET stage = 'done' WHERE id = ?").run(id);
      s.db.prepare("INSERT INTO step_runs (work_id, pipeline, step, kind, attempt, graph_version, started_at, ended_at, status, cost_usd) VALUES (?, 'inbox', 'triage', 'decision', 1, ?, 1000, 3000, 'ok', ?)").run(id, version, cost);
    };
    add(1, "a", 0.1);
    add(2, "b", 0.3);
    add(2, "test-1", 9);
    const byBuild = await s.run("pipeline.compare", { id: "inbox", by: "build" });
    expect(byBuild.columns.map((c: any) => [c.label, c.items.finished, c.items.test])).toEqual([["1.0.1", 1, 0], ["1.1.2", 1, 1]]);
    expect(byBuild.columns[1].items.avgUsd).toBeCloseTo(0.3);
    expect(byBuild.columns[1].steps.triage.runs).toBe(1);
    const byMajor = await s.run("pipeline.compare", { id: "inbox", by: "major" });
    expect(byMajor.columns).toHaveLength(1);
    expect(byMajor.columns[0].items.finished).toBe(2);
    expect(byMajor.columns[0].items.totalUsd).toBeCloseTo(0.4);
  });

  it("calls record the version of their run", () => {
    const s = setup();
    s.e.store.putConfig("pipeline", cfg() as any);
    const v = s.e.runs.versionOf(cfg() as any);
    const id = s.e.runs.createItem({ pipeline: "inbox", version: v, trigger: "t", connector: "c", ref: "r", title: "x", fields: {}, first: [] });
    s.e.runs.logTool({ workId: id, connector: "c", tool: "t", access: "read", input: {}, ok: true, ms: 1 });
    expect((s.db.prepare("SELECT graph_version AS v FROM tool_calls").get() as any).v).toBe(v);
  });

  it("migration 12 labels old rows 1.0.N and backfills calls", () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-versions-mig-"));
    dirs.push(home);
    const db = new DatabaseSync(path.join(home, "t.db"));
    dbs.push(db);
    for (const sql of MIGRATIONS.slice(0, 11)) db.exec(sql as string);
    db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    db.prepare("INSERT INTO meta (key, value) VALUES ('schema', '11')").run();
    db.prepare("INSERT INTO graph_versions (pipeline, version, hash, data, at) VALUES ('p', 4, 'h', '{}', 1)").run();
    db.exec("INSERT INTO work (pipeline, origin_connector, origin_ref, title, description, stage, links, created_at, updated_at, stage_since, graph_version, fields, trigger, visits) VALUES ('p','c','r','t','','done','[]',1,1,1,4,'{}','t','{}')");
    db.exec("INSERT INTO tool_calls (at, work_id, connector, tool, access, ok, duration_ms) VALUES (1, 1, 'c', 't', 'read', 1, 1)");
    const e = new Engine({ db, home, registry: new Registry(), secrets: new MemorySecrets(), clock: () => 1, publish: () => {} });
    expect(e.runs.listVersions("p")[0]).toMatchObject({ label: "1.0.4", source: "migrated" });
    expect((db.prepare("SELECT graph_version AS v FROM tool_calls").get() as any).v).toBe(4);
  });
});

describe("saving over someone else's change", () => {
  it("with the build it was made from, a save is refused once a newer one is there", async () => {
    const s = setup();
    const a = await s.run("pipeline.put", { config: cfg() });
    const b = await s.run("pipeline.put", { config: cfg({ name: "Theirs" }), base: a.version });
    expect(b.version).toBe(a.version + 1);
    await expect(s.run("pipeline.put", { config: cfg({ name: "Mine" }), base: a.version })).rejects.toThrow(/was saved since you opened it/);
    expect(s.e.store.getConfig("pipeline", "inbox")!.name).toBe("Theirs");
    expect((await s.run("pipeline.live", { id: "inbox" })).version.version).toBe(b.version);
    // Without it (ns pipeline put), a save replaces what's there.
    await s.run("pipeline.put", { config: cfg({ name: "Mine" }) });
    expect(s.e.store.getConfig("pipeline", "inbox")!.name).toBe("Mine");
  });

  it("doesn't start or stop the pipeline", async () => {
    const s = setup();
    const on = { triggers: [{ id: "t", kind: "schedule", everySec: 3600 }], steps: [{ id: "ask", name: "Ask", kind: "ask", question: "ok?", outputs: ["ok"] }], edges: [{ from: "t", to: "ask" }] };
    const a = await s.run("pipeline.put", { config: cfg({ ...on, running: true }) });
    expect(a.problems.filter((x: any) => x.level === "error")).toEqual([]);
    expect(a.pipeline.running).toBe(true);
    const b = await s.run("pipeline.put", { config: cfg({ ...on, name: "Edited", running: false }), base: a.version });
    expect(b.pipeline).toMatchObject({ name: "Edited", running: true });
  });

  it("two new pipelines with one name get an id each", async () => {
    const s = setup();
    const made = await Promise.all([1, 2].map(() => s.run("pipeline.create", { name: "Inbox", project: "pj" })));
    expect(made.map((r) => r.pipeline.id).sort()).toEqual(["inbox", "inbox-2"]);
    expect(made[0].pipeline).toMatchObject({ name: "Inbox", project: "pj", running: false, steps: [] });
    await expect(s.run("pipeline.create", { name: " ", project: "pj" })).rejects.toThrow(/needs a name/);
    await expect(s.run("pipeline.create", { name: "x", project: "nope" })).rejects.toThrow();
  });
});
