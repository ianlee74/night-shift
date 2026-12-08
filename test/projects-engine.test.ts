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
        steps: [{ id: "tell", name: "Tell", kind: "action", connector: "acct", tool: "send", input: { text: `${id}: {title}` } }],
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

describe("every pipeline belongs to a project", () => {
  it("can't be saved, imported or started without one", async () => {
    const { s, run } = engine();
    const bare = { ...s.getConfig("pipeline", "pw")!, id: "px", name: "Loose", project: undefined, running: false };
    expect((await run("pipeline.put", { config: bare }) as { error?: { message: string } }).error?.message).toMatch(/Loose needs a project: every pipeline belongs to one\. Pick one\./);
    expect((await run("pipeline.put", { config: { ...bare, project: "web" } })).ok).toBe(true);
    expect((await run("pipeline.start", { id: "pn" }) as { error?: { message: string } }).error?.message).toMatch(/pn needs a project/);
    const yaml = `nightShift: 2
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

