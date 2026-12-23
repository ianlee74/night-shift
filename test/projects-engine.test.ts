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
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { runsList, usageSummary } from "../src/host/reports.js";
import { defineConnector, defineProvider } from "../src/sdk/index.js";

/** Projects in the engine: pausing one project, and AI calls with no pipeline recorded for a project. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const st = { sent: [] as string[] };

const acct = defineConnector({
  kind: "connector",
  type: "acct",
  title: "Account",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [{ name: "send", access: "write", description: "send", input: (z) => z.object({ text: z.string() }) }],
    call: async (_tool, input) => void st.sent.push((input as { text: string }).text),
    intake: { poll: async () => ({ items: ["one", "two"].map((p) => ({ ref: p, title: `from ${p}` })), cursor: null }) },
  }),
});
const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });

function engine() {
  st.sent = [];
  const r = new Registry();
  for (const m of [acct, provider]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-proj-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  let now = Date.now();
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => now });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  s.putConfig("connector", { id: "acct", name: "Account", type: "acct", config: {}, enabled: true });
  s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
  s.putConfig("project", ProjectConfig.parse({ id: "web", name: "Website" }));
  s.putConfig("project", ProjectConfig.parse({ id: "ops", name: "Operations" }));
  for (const [id, project] of [["pw", "web"], ["po", "ops"], ["pn", undefined]] as const)
    s.putConfig(
      "pipeline",
      PipelineConfig.parse({
        id,
        name: id,
        running: true,
        retries: [],
        ...(project ? { project } : {}),
        triggers: [{ id: "in", kind: "connector", connector: "acct", intervalSec: 60 }],
        steps: [{ id: "tell", name: "Tell", kind: "action", connector: "acct", tool: "send", input: { text: `${id}: {{title}}` } }],
        edges: [{ from: "in", to: "tell" }],
      }),
    );
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      e.tick();
      await e.idle();
      now += 61_000;
    }
  };
  const table = engineCommands({ engine: e, home: dir, modulesDir: path.join(dir, "modules"), reloadModules: async () => {} } as Parameters<typeof engineCommands>[0]);
  const run = (cmd: string, args: unknown = {}) => dispatch(table, cmd, args, { origin: "ui" });
  return { e, s, settle, run, now: () => now };
}

const titles = (s: Engine["store"], pipeline: string) =>
  s
    .listWork()
    .filter((w) => w.pipeline === pipeline)
    .map((w) => w.title)
    .sort();

describe("focus (ns run --only)", () => {
  const res = async (run: (c: string, a?: unknown) => Promise<unknown>, cmd: string, args: unknown = {}) => (await run(cmd, args)) as { ok: boolean; result?: any; error?: { message: string } };

  it("holds every pipeline outside it, and lifting it resumes them", async () => {
    const { e, s, settle } = engine();
    e.setFocus(["po"]);
    expect([e.holdOf(s.getConfig("pipeline", "po")), e.holdOf(s.getConfig("pipeline", "pw"))]).toEqual([null, "focus"]);
    await settle();
    expect(titles(s, "pw")).toEqual([]);
    expect(titles(s, "pn")).toEqual([]);
    expect(titles(s, "po")).toEqual(["from one", "from two"]);
    e.setFocus(null);
    await settle();
    expect(titles(s, "pw")).toEqual(["from one", "from two"]);
  });

  it("refuses a trigger check with the focus message, and the global pause still wins", async () => {
    const { e, s } = engine();
    e.setFocus(["po"]);
    await expect(e.checkTrigger("pw", "in")).rejects.toThrow(/running only some pipelines \(ns run --only\)/);
    e.setPaused(true);
    expect(e.holdOf(s.getConfig("pipeline", "pw"))).toBe("all");
    expect(e.holdOf(s.getConfig("pipeline", "po"))).toBe("all");
  });

  it("is session-only, and publishes app.paused with the focus", () => {
    const { e, s } = engine();
    const seen: unknown[] = [];
    const orig = (e as any).publish.bind(e);
    (e as any).publish = (t: string, p: unknown) => (t === "app.paused" && seen.push(p), orig(t, p));
    e.setFocus(["pw"]);
    expect(seen).toEqual([{ focus: ["pw"] }]);
    const again = new Engine({ db: (s as unknown as { db: DatabaseSync }).db, home: os.tmpdir(), registry: new Registry(), secrets: new MemorySecrets() });
    expect(again.focusIds).toBeNull();
  });

  it("pipeline.focus resolves ids, rejects unknown ones and clears with null or []", async () => {
    const { e, run } = engine();
    expect((await res(run, "pipeline.focus", { ids: ["nope"] })).error?.message).toMatch(/No pipeline/);
    expect((await res(run, "pipeline.focus", { ids: ["po"] })).result).toEqual({ focus: ["po"] });
    const row = (await res(run, "pipeline.overview")).result.find((r: { id: string }) => r.id === "pw");
    expect([row.heldBy, row.held]).toEqual(["focus", true]);
    expect((await res(run, "pipeline.live", { id: "pw" })).result.pausedBy).toBe("focus");
    expect((await res(run, "pipeline.focus", { ids: [] })).result).toEqual({ focus: null });
    await run("pipeline.focus", { ids: ["pw"] });
    expect((await res(run, "pipeline.focus", { ids: null })).result).toEqual({ focus: null });
    expect(e.focusIds).toBeNull();
  });

  it("pipeline.overview returns rows in name order, and a renamed pipeline moves", async () => {
    const { s, run } = engine();
    const base = s.getConfig("pipeline", "pw")!;
    s.putConfig("pipeline", { ...base, id: "a-zed", name: "Zed" });
    s.putConfig("pipeline", { ...base, id: "z-apple", name: "apple" });
    const order = async () => ((await res(run, "pipeline.overview")).result as { id: string }[]).map((r) => r.id).filter((id) => id === "a-zed" || id === "z-apple");
    expect(await order()).toEqual(["z-apple", "a-zed"]);
    s.putConfig("pipeline", { ...s.getConfig("pipeline", "z-apple")!, name: "Zzz" });
    expect(await order()).toEqual(["a-zed", "z-apple"]);
    const all = ((await res(run, "pipeline.overview")).result as { id: string }[]).map((r) => r.id);
    expect(all).toEqual(["pn", "po", "pw", "a-zed", "z-apple"]);
  });
});

describe("pausing one project", () => {
  it("takes in and starts nothing for that project while the others run", async () => {
    const { e, s, settle } = engine();
    e.setProjectPaused("web", true);
    await settle();
    expect(titles(s, "pw")).toEqual([]);
    expect(titles(s, "po")).toEqual(["from one", "from two"]);
    expect(s.listWork().filter((w) => w.pipeline === "po").every((w) => w.stage === "done")).toBe(true);
    expect(st.sent.filter((x) => x.startsWith("pw:"))).toEqual([]);
    e.setProjectPaused("web", false);
    await settle();
    expect(titles(s, "pw")).toEqual(["from one", "from two"]);
    expect(st.sent.filter((x) => x.startsWith("pw:")).sort()).toEqual(["pw: from one", "pw: from two"]);
  });

  it("holds work already taken in, even a test item", async () => {
    const { e, s, settle } = engine();
    const id = e.testItem("pw", undefined, { title: "held" });
    e.setProjectPaused("web", true);
    await settle();
    expect(s.work(id)!.stage).toBe("running");
    expect(e.runs.stepRuns(id)).toEqual([]);
    expect(e.pausedProjects).toEqual(["web"]);
  });

  it("forgets the pause when the project is removed", async () => {
    const { e, run } = engine();
    e.setProjectPaused("ops", true);
    // Every pipeline belongs to a project: one with pipelines stays until they're moved.
    expect((await run("project.remove", { id: "ops" }) as { error?: { message: string } }).error?.message).toMatch(/Move or delete its pipelines first: po/);
    expect((await run("pipeline.remove", { id: "po" })).ok).toBe(true);
    expect((await run("project.remove", { id: "ops" })).ok).toBe(true);
    expect(e.pausedProjects).toEqual([]);
  });
});

describe("pausing one pipeline", () => {
  const res = async (run: (c: string, a?: unknown) => Promise<unknown>, cmd: string, args: unknown = {}) => (await run(cmd, args)) as { ok: boolean; result?: any; error?: { message: string } };

  it("takes in nothing for that pipeline while the others run", async () => {
    const { e, s, settle } = engine();
    e.setPipelinePaused("pw", true);
    await settle();
    expect(titles(s, "pw")).toEqual([]);
    expect(titles(s, "po")).toEqual(["from one", "from two"]);
    e.setPipelinePaused("pw", false);
    await settle();
    expect(titles(s, "pw")).toEqual(["from one", "from two"]);
  });

  it("doesn't hold a test item in a paused pipeline", async () => {
    const { e, s, settle } = engine();
    const id = e.testItem("pw", undefined, { title: "held" });
    e.setPipelinePaused("pw", true);
    await settle();
    // Its only step is an action, so a test item stops before it.
    const b = e.runs.branches(id)[0]!;
    expect(b.status).toBe("paused");
    expect(b.reason).toBe("Paused before Tell (a test item).");
    e.release({ branch: b.id });
    await settle();
    expect(s.work(id)!.stage).toBe("done");
    expect(st.sent).toContain("pw: [test] held");
  });

  it("Stop lifts the pipeline's pause, so Start runs it", async () => {
    const { e, s, settle, run } = engine();
    e.setPipelinePaused("pw", true);
    const r = await res(run, "pipeline.stop", { id: "pw" });
    expect(r.result).toEqual({ id: "pw", running: false, resumed: true });
    expect(e.pausedPipelines).toEqual([]);
    expect(e.store.setting<string[]>("pausedPipelines", ["x"])).toEqual([]);
    await run("pipeline.start", { id: "pw" });
    await settle();
    expect(titles(s, "pw")).toEqual(["from one", "from two"]);
  });

  it("Stop on an unpaused pipeline publishes no app.paused and has no resumed", async () => {
    const { e, run } = engine();
    const seen: string[] = [];
    const orig = (e as any).publish.bind(e);
    (e as any).publish = (t: string, p: unknown) => (seen.push(t), orig(t, p));
    const r = await res(run, "pipeline.stop", { id: "pw" });
    expect(r.result).toEqual({ id: "pw", running: false });
    expect(seen).not.toContain("app.paused");
  });

  it("Stop keeps the global and project pauses", async () => {
    const { e, run } = engine();
    e.setPaused(true);
    e.setProjectPaused("web", true);
    e.setPipelinePaused("pw", true);
    await run("pipeline.stop", { id: "pw" });
    expect(e.paused).toBe(true);
    expect(e.pausedProjects).toContain("web");
    expect(e.pausedPipelines).toEqual([]);
  });

  it("a pipeline paused while stopped stays held when started; resume runs it", async () => {
    const { e, s, settle, run } = engine();
    e.setRunning("pw", false);
    e.setPipelinePaused("pw", true);
    e.setRunning("pw", true);
    await settle();
    expect(titles(s, "pw")).toEqual([]);
    await run("pipeline.resume", { id: "pw" });
    await settle();
    expect(titles(s, "pw")).toEqual(["from one", "from two"]);
  });

  it("is forgotten on remove, not copied, kept by a save, and survives a restart", async () => {
    const { e, s, run } = engine();
    e.setPipelinePaused("pw", true);
    e.setPipelinePaused("pw", true);
    expect(e.pausedPipelines).toEqual(["pw"]);
    const copy = await res(run, "pipeline.copy", { id: "pw", project: "web" });
    expect(copy.ok).toBe(true);
    expect(e.pausedPipelines).toEqual(["pw"]);
    const cfg = s.getConfig("pipeline", "pw")!;
    expect((await res(run, "pipeline.put", { config: cfg })).ok).toBe(true);
    expect(e.pausedPipelines).toEqual(["pw"]);
    const again = new Engine({ db: (s as unknown as { db: DatabaseSync }).db, home: os.tmpdir(), registry: new Registry(), secrets: new MemorySecrets() });
    expect(again.pausedPipelines).toEqual(["pw"]);
    expect((await res(run, "pipeline.remove", { id: "pw" })).ok).toBe(true);
    expect(e.pausedPipelines).toEqual([]);
  });

  it("pauses and resumes through commands", async () => {
    const { e, run } = engine();
    expect((await res(run, "pipeline.pause", { id: "nope" })).error?.message).toMatch(/No pipeline/);
    expect((await res(run, "pipeline.pause", { id: "pw" })).result).toEqual({ id: "pw", paused: true });
    let live = (await res(run, "pipeline.live", { id: "pw" })).result;
    expect([live.paused, live.pausedBy]).toEqual([true, "pipeline"]);
    const row = (await res(run, "pipeline.overview")).result.find((r: { id: string }) => r.id === "pw");
    expect([row.paused, row.held]).toEqual([true, true]);
    expect(typeof row.description).toBe("string");
    e.setPaused(true);
    live = (await res(run, "pipeline.live", { id: "pw" })).result;
    expect(live.pausedBy).toBe("all");
    e.setPaused(false);
    await run("pipeline.resume", { id: "pw" });
    live = (await res(run, "pipeline.live", { id: "pw" })).result;
    expect([live.paused, live.pausedBy]).toEqual([false, null]);
    const row2 = (await res(run, "pipeline.overview")).result.find((r: { id: string }) => r.id === "pw");
    expect([row2.paused, row2.held]).toEqual([false, false]);
    expect(live.summary.active).toBe(row2.inFlight);
    expect(live.summary.needsYou).toBe(row2.needsYou);
  });
});

describe("every pipeline belongs to a project", () => {
  it("can't be saved, imported or started without one", async () => {
    const { s, run } = engine();
    const bare = { ...s.getConfig("pipeline", "pw")!, id: "px", name: "Loose", project: undefined, running: false };
    expect((await run("pipeline.put", { config: bare }) as { error?: { message: string } }).error?.message).toMatch(/Loose needs a project: every pipeline belongs to one\. Pick one\./);
    expect((await run("pipeline.put", { config: { ...bare, project: "web" } })).ok).toBe(true);
    expect((await run("pipeline.start", { id: "pn" }) as { error?: { message: string } }).error?.message).toMatch(/pn needs a project/);
    const yaml = `nightShift: 3
pipelines:
  - { id: py, name: Imported }
`;
    expect((await run("pipeline.import", { yaml, dryRun: true })).ok).toBe(true);
    expect((await run("pipeline.import", { yaml }) as { error?: { message: string } }).error?.message).toMatch(/Imported needs a project/);
    expect((await run("pipeline.import", { yaml, project: "ops" })).ok).toBe(true);
    expect(s.getConfig("pipeline", "py")!.project).toBe("ops");
  });

  it("at start, pipelines with no project (or a project that's gone) go into My pipelines", () => {
    const { s } = engine();
    s.putConfig("pipeline", { ...s.getConfig("pipeline", "po")!, id: "pg", project: "gone" });
    const db = (s as unknown as { db: DatabaseSync }).db;
    const again = new Engine({ db, home: os.tmpdir(), registry: new Registry(), secrets: new MemorySecrets() });
    const into = (id: string) => again.store.getConfig("pipeline", id)!.project;
    expect([into("pn"), into("pg"), into("pw"), into("po")]).toEqual(["my-pipelines", "my-pipelines", "web", "ops"]);
    expect(again.store.getConfig("project", "my-pipelines")).toMatchObject({ name: "My pipelines" });
    expect(again.store.getConfig("project", "my-pipelines")!.workspace).toBeUndefined();
  });
});

describe("AI calls with no pipeline", () => {
  it("count for the project they were made for, and for none otherwise", () => {
    const { e, s, now } = engine();
    const call = (costUsd: number, extra: object) => s.recordAi({ kind: "ask", provider: "p", stage: "assistant", usage: { costUsd, costSource: "vendor" }, durationMs: 1, ok: true, ...extra });
    call(1, { project: "web" }); // asked while looking at Website
    call(2, {}); // generic
    call(4, { pipeline: "pw" }); // a pipeline's call follows the pipeline
    call(8, { pipeline: "po", project: "web" }); // a pipeline's own project wins
    const range = { from: now() - 60_000, to: now() + 60_000 };
    expect(usageSummary(e, { ...range, project: "web" }).totals.cost).toBe(5);
    expect(usageSummary(e, { ...range, project: "ops" }).totals.cost).toBe(8);
    expect(usageSummary(e, range).totals.cost).toBe(15);
    for (const project of ["web", "ops"]) {
      const u = usageSummary(e, { ...range, project, providers: true });
      expect(u.providers!.rows.reduce((x, r) => x + r.cost, 0)).toBe(u.totals.cost);
      expect(u.providers!.rows.reduce((x, r) => x + r.runs, 0)).toBe(u.totals.runs);
    }
    const by = Object.fromEntries(usageSummary(e, { ...range, by: "project" }).breakdown.map((b) => [b.key, b.cost]));
    expect(by).toEqual({ Website: 5, Operations: 8, "No project": 2 });
    expect(runsList(e, { project: "web" }).calls.length).toBe(2);
    // A project budget counts them too.
    e.ai.budgets.set([{ id: "web-day", scope: "project", target: "web", period: "day", limitUsd: 5 }]);
    expect(e.ai.budgets.states()[0]!.spent).toBe(5);
    expect(e.ai.scopeBlocked(undefined, "web")).not.toBeNull();
    expect(e.ai.scopeBlocked(undefined)).toBeNull();
  });
});

