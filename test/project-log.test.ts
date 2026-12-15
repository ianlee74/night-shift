import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { Store } from "../src/core/store.js";
import { checkPipeline } from "../src/core/validate.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { projectSummary } from "../src/host/reports.js";
import { defineConnector, defineProvider } from "../src/sdk/index.js";

/** The project log: the Write to the project log action, its store, commands and summary. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
  Store.secretValues.clear();
});

const acct = defineConnector({
  kind: "connector",
  type: "acct",
  title: "Account",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [],
    call: async () => ({}),
    intake: { poll: async () => ({ items: [], cursor: null }) },
  }),
});
const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });

const logPipeline = (id: string, project: string, input: unknown) =>
  PipelineConfig.parse({
    id,
    name: id,
    running: true,
    retries: [],
    project,
    triggers: [{ id: "in", kind: "connector", connector: "acct", intervalSec: 60 }],
    steps: [{ id: "log", name: "Log", kind: "action", function: "project-log", input }],
    edges: [{ from: "in", to: "log" }],
  });

function setup() {
  const r = new Registry();
  for (const m of [acct, provider]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-plog-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  let now = 1_800_000_000_000;
  const topics: [string, unknown][] = [];
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => now, publish: (t, d) => void topics.push([t, d]) });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  s.putConfig("connector", { id: "acct", name: "Account", type: "acct", config: {}, enabled: true });
  s.putConfig("provider", { id: "p", name: "proj-p", type: "cap", config: {}, isDefault: true });
  s.putConfig("project", ProjectConfig.parse({ id: "proj-p", name: "Project P" }));
  s.putConfig("project", ProjectConfig.parse({ id: "proj-q", name: "Project Q" }));
  const table = engineCommands({ engine: e, home: dir, modulesDir: path.join(dir, "modules"), reloadModules: async () => {} } as Parameters<typeof engineCommands>[0]);
  const run = async (cmd: string, args: unknown = {}): Promise<unknown> => {
    const r = (await dispatch(table, cmd, args, { origin: "ui" })) as { ok: boolean; result?: unknown; error?: { message: string } };
    if (!r.ok) throw new Error(r.error?.message ?? "failed");
    return r.result;
  };
  const setNow = (n: number) => (now = n);
  /** Runs a test item through the pipeline, releasing its hold before the action. */
  const item = async (pipeline: string, title = "hello") => {
    const id = e.testItem(pipeline, undefined, { title });
    const settle = async () => {
      for (let i = 0; i < 4; i++) {
        e.tick();
        await e.idle();
        setNow(now + 61_000);
      }
    };
    await settle();
    e.release({ pipeline, step: "log" });
    await settle();
    return id;
  };
  return { e, s, run, item, topics, setNow, now: () => now };
}

const rowsOf = (s: Engine["store"], project: string) => s.projectLog({ project, limit: 100 });

describe("Write to the project log", () => {
  it("writes one entry with the project, pipeline, item and filled text, and logs a tool call", async () => {
    const t = setup();
    t.s.putConfig("pipeline", logPipeline("pl", "proj-p", { text: "Done: {{title}}", level: "success" }));
    const id = await t.item("pl");
    const rows = rowsOf(t.s, "proj-p");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ project: "proj-p", pipeline: "pl", workId: id, level: "success", text: "Done: [test] hello", test: true, step: "log" });
    expect(t.s.work(id)?.stage).toBe("done");
    const call = t.e.store.db.prepare("SELECT connector, tool, access FROM tool_calls WHERE work_id = ?").get(id);
    expect(call).toMatchObject({ connector: "night-shift", tool: "project-log", access: "write" });
    expect(t.topics.some(([topic]) => topic === "project.log.changed")).toBe(true);
  });

  it("fails the step when the text comes out empty", async () => {
    const t = setup();
    t.s.putConfig("pipeline", logPipeline("pl", "proj-p", { text: "{{fields.nothing}}" }));
    const id = await t.item("pl");
    expect(rowsOf(t.s, "proj-p")).toHaveLength(0);
    expect(t.s.work(id)?.stage).not.toBe("done");
    const runs = t.s.db.prepare("SELECT * FROM step_runs WHERE work_id = ?").all(id);
    expect(JSON.stringify([runs, t.s.work(id)?.reason, t.s.listNeeds({ open: true })])).toContain("Write to the project log has nothing to write: its text came out empty");
  });

  it("stores a secret value as [secret]", async () => {
    const t = setup();
    Store.secretValues.add("hunter2-secret");
    t.s.putConfig("pipeline", logPipeline("pl", "proj-p", { text: "token hunter2-secret leaked", title: "T hunter2-secret" }));
    await t.item("pl");
    const [r] = rowsOf(t.s, "proj-p");
    expect(r!.text).toBe("token [secret] leaked");
    expect(r!.title).toBe("T [secret]");
  });

  it("keeps old entries under the old project when the pipeline moves", async () => {
    const t = setup();
    t.s.putConfig("pipeline", logPipeline("pl", "proj-p", { text: "one" }));
    await t.item("pl");
    t.s.putConfig("pipeline", logPipeline("pl", "proj-q", { text: "two" }));
    await t.item("pl");
    expect(rowsOf(t.s, "proj-p").map((r) => r.text)).toEqual(["one"]);
    expect(rowsOf(t.s, "proj-q").map((r) => r.text)).toEqual(["two"]);
  });

  it("prunes by days, and keeps everything with 0", async () => {
    const t = setup();
    const day = 86_400_000;
    t.setNow(1_800_000_000_000);
    t.s.addProjectLog({ project: "proj-p", level: "info", text: "old" });
    t.setNow(1_800_000_000_000 + 3 * day);
    t.s.addProjectLog({ project: "proj-p", level: "info", text: "new" });
    t.e.prune();
    expect(rowsOf(t.s, "proj-p")).toHaveLength(2);
    await t.run("retention.set", { projectLogDays: 1 });
    expect(rowsOf(t.s, "proj-p").map((r) => r.text)).toEqual(["new"]);
    expect((await t.run("retention.get")) as { projectLogDays: number }).toMatchObject({ projectLogDays: 1 });
    await expect(t.run("retention.set", { projectLogDays: -1 })).rejects.toThrow();
  });

  it("is deleted with its project", async () => {
    const t = setup();
    t.s.addProjectLog({ project: "proj-q", level: "info", text: "x" });
    t.s.addProjectLog({ project: "proj-p", level: "info", text: "y" });
    await t.run("project.remove", { id: "proj-q" });
    expect(rowsOf(t.s, "proj-q")).toHaveLength(0);
    expect(rowsOf(t.s, "proj-p")).toHaveLength(1);
  });
});

describe("project-log validation", () => {
  const ctx = { connectors: new Map([["gh", { type: "github", replyable: true, trigger: true, codeHost: true, trustGate: true }]]), functions: new Map(), repoVisibility: () => "public" } as never;
  const mk = (input: unknown, extra: object[] = []) =>
    PipelineConfig.parse({
      id: "p",
      name: "proj-p",
      project: "proj-p",
      triggers: [{ id: "in", kind: "connector", connector: "gh", untrusted: "take", query: { search: "repo:o/r is:issue" } }],
      steps: [{ id: "log", name: "Log", kind: "action", function: "project-log", input }, ...extra],
      edges: [{ from: "in", to: "log" }, ...(extra.length ? [{ from: "log", to: "c" }] : [])],
    });
  const errors = (p: PipelineConfig) => checkPipeline(p, ctx).filter((x) => x.level === "error").map((x) => x.message);

  it("needs text, and a known level", () => {
    expect(errors(mk({}))).toEqual(expect.arrayContaining([expect.stringContaining("the text to write")]));
    expect(errors(mk({ text: 5 }))).toEqual(expect.arrayContaining([expect.stringContaining("the text to write")]));
    expect(errors(mk({ text: "x", level: "loud" }))).toEqual(expect.arrayContaining([expect.stringContaining("loud")]));
    expect(errors(mk({ text: "x", level: "warning" }))).toEqual([]);
  });

  it("gives no public-repo warning for the log, but still for a write", () => {
    const warns = (p: PipelineConfig) => checkPipeline(p, ctx).filter((x) => x.message.includes("without an Ask me"));
    expect(warns(mk({ text: "x" }))).toHaveLength(0);
    const withComment = mk({ text: "x" }, [{ id: "c", name: "Comment", kind: "action", connector: "gh", tool: "comment", input: {} }]);
    const w = warns(withComment);
    expect(w).toHaveLength(1);
    expect(w[0]!.message).toContain("which writes");
  });
});

describe("project log commands", () => {
  it("pages with before and more, and filters by level, pipeline and text (% is literal)", async () => {
    const t = setup();
    for (let i = 1; i <= 5; i++) t.s.addProjectLog({ project: "proj-p", level: i === 2 ? "error" : "info", text: `entry ${i}`, pipeline: i % 2 ? "a" : "b" });
    t.s.addProjectLog({ project: "proj-p", level: "info", text: "100% sure", title: "Pct" });
    t.s.addProjectLog({ project: "proj-q", level: "info", text: "other project" });
    const page1 = (await t.run("project.log", { id: "proj-p", limit: 4 })) as { entries: { id: number; text: string }[]; more: boolean };
    expect(page1.entries.map((x) => x.text)).toEqual(["100% sure", "entry 5", "entry 4", "entry 3"]);
    expect(page1.more).toBe(true);
    const page2 = (await t.run("project.log", { id: "proj-p", limit: 4, before: page1.entries.at(-1)!.id })) as { entries: { text: string }[]; more: boolean };
    expect(page2.entries.map((x) => x.text)).toEqual(["entry 2", "entry 1"]);
    expect(page2.more).toBe(false);
    const errs = (await t.run("project.log", { id: "proj-p", level: "error" })) as { entries: { text: string }[] };
    expect(errs.entries.map((x) => x.text)).toEqual(["entry 2"]);
    const pa = (await t.run("project.log", { id: "proj-p", pipeline: "a" })) as { entries: { text: string }[] };
    expect(pa.entries.map((x) => x.text)).toEqual(["entry 5", "entry 3", "entry 1"]);
    const pct = (await t.run("project.log", { id: "proj-p", q: "%" })) as { entries: { text: string }[] };
    expect(pct.entries.map((x) => x.text)).toEqual(["100% sure"]);
    const under = (await t.run("project.log", { id: "proj-p", q: "_" })) as { entries: unknown[] };
    expect(under.entries).toHaveLength(0);
    await expect(t.run("project.log", { id: "proj-p", level: "loud" })).rejects.toThrow();
  });

  it("log-write validates and writes an entry with no pipeline or item", async () => {
    const t = setup();
    await expect(t.run("project.log-write", { id: "proj-p", text: "  " })).rejects.toThrow();
    await expect(t.run("project.log-write", { id: "proj-p", text: "x", level: "loud" })).rejects.toThrow();
    await expect(t.run("project.log-write", { id: "nope", text: "x" })).rejects.toThrow();
    await t.run("project.log-write", { id: "proj-p", text: "from a script", title: "Hi", level: "warning" });
    expect(rowsOf(t.s, "proj-p")[0]).toMatchObject({ text: "from a script", title: "Hi", level: "warning", pipeline: null, workId: null });
    expect(t.topics.some(([topic]) => topic === "project.log.changed")).toBe(true);
  });
});

describe("projectSummary", () => {
  const day = 86_400_000;
  function seeded() {
    const t = setup();
    const mkp = (id: string, project: string) => t.s.putConfig("pipeline", logPipeline(id, project, { text: "x" }));
    mkp("pa", "proj-p");
    mkp("pb", "proj-p");
    mkp("pq", "proj-q");
    const work = (pipeline: string, stage: string, created: number, updated: number) => {
      const id = t.s.createWork({ pipeline, origin: { connector: "acct", ref: `r${Math.random()}` }, title: `${pipeline} ${stage}`, triageWorker: "x" });
      t.s.db.prepare("UPDATE work SET stage = ?, created_at = ?, updated_at = ? WHERE id = ?").run(stage, created, updated, id);
      return id;
    };
    const now = t.now();
    return { ...t, work, now };
  }

  it("counts done, failed, cancelled in range, active, success rate and median", () => {
    const t = seeded();
    const { now } = t;
    t.work("pa", "done", now - 5 * day, now - 5 * day + 1000);
    t.work("pa", "done", now - 4 * day, now - 4 * day + 3000);
    t.work("pa", "done", now - 3 * day, now - 3 * day + 2000);
    t.work("pb", "failed", now - 2 * day, now - 2 * day);
    t.work("pb", "cancelled", now - 2 * day, now - 2 * day);
    t.work("pb", "running", now - day, now - day);
    t.work("pq", "done", now - day, now - day);
    t.work("pa", "done", now - 200 * day, now - 200 * day + 1000);
    const week = projectSummary(t.e, "proj-p", now - 7 * day, now + 1);
    expect(week.totals).toMatchObject({ done: 3, failed: 1, cancelled: 1, active: 1, successRate: 0.75, medianDoneMs: 2000 });
    expect(week.byPipeline.map((p) => [p.pipeline, p.done, p.failed, p.active])).toEqual([
      ["pa", 3, 0, 0],
      ["pb", 0, 1, 1],
    ]);
    expect(week.recent.map((r) => r.stage)).toEqual(["failed", "done", "done", "done"]);
    const all = projectSummary(t.e, "proj-p");
    expect(all.totals.done).toBe(4);
    expect(projectSummary(t.e, "proj-p", now - 7 * day).totals.successRate).toBe(0.75);
  });

  it("shows no success rate when nothing finished", () => {
    const t = seeded();
    const s = projectSummary(t.e, "proj-p");
    expect(s.totals).toMatchObject({ done: 0, successRate: null, medianDoneMs: null });
  });

  it("sums cost from the project's pipelines and pipeline-less calls tagged for it", () => {
    const t = seeded();
    const call = (pipeline: string | null, project: string | null, cost: number) =>
      t.s.db
        .prepare("INSERT INTO ai_calls (at, kind, provider, pipeline, project, cost_usd, ok) VALUES (?, 'ask', 'p', ?, ?, ?, 1)")
        .run(t.now, pipeline, project, cost);
    call("pa", null, 1);
    call(null, "proj-p", 2);
    call("pq", null, 4);
    call(null, "proj-q", 8);
    const s = projectSummary(t.e, "proj-p");
    expect(s.totals.costUsd).toBe(3);
    expect(s.totals.aiCalls).toBe(2);
    expect(s.byPipeline.find((p) => p.pipeline === "pa")!.costUsd).toBe(1);
  });

  it("gives each recently finished item its reference", async () => {
    const t = seeded();
    const { now } = t;
    const mk = (origin: { connector: string; ref: string; url?: string; data?: Record<string, unknown> }) => {
      const id = t.s.createWork({ pipeline: "pa", origin, title: origin.ref, triageWorker: "x" });
      t.s.db.prepare("UPDATE work SET stage = 'done', created_at = ?, updated_at = ? WHERE id = ?").run(now - day, now - 1000, id);
    };
    mk({ connector: "acct", ref: "o/r#12", url: "https://x/12" });
    mk({ connector: "acct", ref: "rel", data: { kind: "release", tag: "v1.0" } });
    mk({ connector: "acct", ref: "/some/file.txt" });
    const check = (recent: { title: string; ref: unknown }[]) => {
      const m = Object.fromEntries(recent.map((x) => [x.title, x.ref]));
      expect(m["o/r#12"]).toEqual({ label: "#12", full: "o/r#12", url: "https://x/12" });
      expect(m["rel"]).toEqual({ label: "v1.0", full: "rel" });
      expect(m["/some/file.txt"]).toBeNull();
    };
    check(projectSummary(t.e, "proj-p").recent);
    check(((await t.run("project.summary", { id: "proj-p" })) as ReturnType<typeof projectSummary>).recent);
  });

  it("counts log entries and warnings", async () => {
    const t = seeded();
    t.s.addProjectLog({ project: "proj-p", level: "info", text: "a" });
    t.s.addProjectLog({ project: "proj-p", level: "error", text: "b" });
    t.s.addProjectLog({ project: "proj-q", level: "error", text: "c" });
    const r = (await t.run("project.summary", { id: "proj-p" })) as ReturnType<typeof projectSummary>;
    expect(r.totals).toMatchObject({ logCount: 2, logWarnings: 1 });
  });
});
