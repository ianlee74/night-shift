import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PipelineConfig, ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { runsList, usageSummary } from "../src/host/reports.js";
import { defineConnector, defineProvider, defineWorker } from "../src/sdk/index.js";

/**
 * Projects in the engine: what a pipeline uses of a shared connector, pausing one project, AI calls
 * with no pipeline recorded for a project, and app-wide notices limited to a project.
 */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const st = { sent: [] as string[], made: 0 };

/** A connector with named parts (like a GitHub account's repos); a pipeline says which it uses. */
const parts = defineConnector({
  kind: "connector",
  type: "parts",
  title: "Parts",
  configSchema: (z) => z.object({ parts: z.array(z.string()).default([]) }),
  pipelineSchema: (z) => z.object({ parts: z.array(z.string()).default([]) }),
  forPipeline: (config, use) => (use.parts.length ? { ...config, parts: use.parts } : config),
  create: (ctx) => {
    st.made++;
    const have = (ctx.config as { parts: string[] }).parts;
    return {
      tools: () => [
        { name: "read", access: "read", description: "Reads a part", input: (z) => z.object({ part: z.string() }) },
        { name: "send", access: "write", description: "send", input: (z) => z.object({ text: z.string() }).passthrough() },
      ],
      call: async (tool, input) => {
        if (tool === "send") return void st.sent.push((input as { text: string }).text);
        const part = (input as { part: string }).part;
        if (!have.length) throw new Error("no parts are set for this pipeline");
        if (!have.includes(part)) throw new Error(`"${part}" isn't one of this pipeline's parts`);
        return { part };
      },
      intake: { poll: async () => ({ items: have.map((p) => ({ ref: p, title: `from ${p}` })), cursor: null }) },
    };
  },
});
const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });
const triage = defineWorker({ kind: "worker", name: "t", title: "T", role: "triage", triage: async (work) => ({ kind: "ready", type: "a", description: work.title }) });
const builder = defineWorker({
  kind: "worker",
  name: "b",
  title: "B",
  role: "builder",
  build: async () => {
    throw new Error("build broke");
  },
});

function engine() {
  st.sent = [];
  st.made = 0;
  const r = new Registry();
  for (const m of [parts, provider, triage, builder]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-proj-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  let now = Date.now();
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => now });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  s.putConfig("connector", { id: "acct", name: "Account", type: "parts", config: {}, enabled: true });
  s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
  s.putConfig("project", ProjectConfig.parse({ id: "web", name: "Website" }));
  s.putConfig("project", ProjectConfig.parse({ id: "ops", name: "Operations" }));
  const grants = [{ connector: "acct", access: "write" as const }];
  s.putConfig("worker", { id: "t", name: "T", role: "triage", module: "t", config: {}, grants, accepts: [], automation: true, enabled: true, cap: 5, priority: 0, intervalSec: 60 });
  s.putConfig("worker", { id: "b", name: "B", role: "builder", module: "b", config: {}, grants, accepts: [], automation: true, enabled: true, cap: 5, priority: 0, intervalSec: 60 });
  // pw works in "one", po and pn in both.
  for (const [id, project, uses] of [["pw", "web", ["one"]], ["po", "ops", ["one", "two"]], ["pn", undefined, ["one", "two"]]] as const)
    s.putConfig(
      "pipeline",
      PipelineConfig.parse({ id, name: id, automation: true, ...(project ? { project } : {}), uses: { acct: { parts: uses } }, intake: [{ connector: "acct", query: {}, intervalSec: 60 }], triage: "t", routes: [{ type: "a", builder: "b" }], retries: [] }),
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

describe("what a pipeline uses of a connector", () => {
  it("lets the pipeline's calls reach only that", async () => {
    const { e, s } = engine();
    const worker = s.getConfig("worker", "b")!;
    await expect(e.gateway.call({ worker, pipeline: "pw" }, "acct", "read", { part: "one" })).resolves.toEqual({ part: "one" });
    await expect(e.gateway.call({ worker, pipeline: "pw" }, "acct", "read", { part: "two" })).rejects.toThrow(/isn't one of this pipeline's parts/);
    await expect(e.gateway.call({ worker, pipeline: "po" }, "acct", "read", { part: "two" })).resolves.toEqual({ part: "two" });
    // The connector by itself is only the connection: with no pipeline there is nothing to reach.
    await expect(e.gateway.call({ worker }, "acct", "read", { part: "one" })).rejects.toThrow(/no parts are set/);
  });

  it("falls back to the connector's own list for a pipeline that names nothing (older setups)", async () => {
    const { e, s } = engine();
    s.putConfig("connector", { id: "acct", name: "Account", type: "parts", config: { parts: ["old"] }, enabled: true });
    s.putConfig("pipeline", { ...s.getConfig("pipeline", "pn")!, uses: {} });
    const worker = s.getConfig("worker", "b")!;
    await expect(e.gateway.call({ worker, pipeline: "pn" }, "acct", "read", { part: "old" })).resolves.toEqual({ part: "old" });
    await expect(e.gateway.call({ worker, pipeline: "pw" }, "acct", "read", { part: "old" })).rejects.toThrow(/isn't one of this pipeline's parts/);
  });

  it("takes in only from what each pipeline uses", async () => {
    const { s, settle } = engine();
    await settle();
    expect(titles(s, "pw")).toEqual(["from one"]);
    expect(titles(s, "po")).toEqual(["from one", "from two"]);
  });

  it("checks the setting when the pipeline is saved, and a change takes effect at once", async () => {
    const { e, s, run } = engine();
    const worker = s.getConfig("worker", "b")!;
    await e.gateway.call({ worker, pipeline: "pw" }, "acct", "read", { part: "one" });
    const pw = s.getConfig("pipeline", "pw")!;
    expect((await run("pipeline.put", { config: { ...pw, uses: { acct: { parts: "one" } } } })).ok).toBe(false);
    expect((await run("pipeline.put", { config: { ...pw, uses: { nope: {} } } })).ok).toBe(false);
    expect((await run("pipeline.put", { config: { ...pw, uses: { acct: { parts: ["two"] } } } })).ok).toBe(true);
    await expect(e.gateway.call({ worker, pipeline: "pw" }, "acct", "read", { part: "one" })).rejects.toThrow();
    await expect(e.gateway.call({ worker, pipeline: "pw" }, "acct", "read", { part: "two" })).resolves.toEqual({ part: "two" });
  });
});

describe("pausing one project", () => {
  it("takes in and starts nothing for that project while the others run", async () => {
    const { e, s, settle } = engine();
    e.setProjectPaused("web", true);
    await settle();
    expect(titles(s, "pw")).toEqual([]);
    expect(titles(s, "po").length).toBe(2);
    expect(s.listWork().filter((w) => w.pipeline === "po").every((w) => w.stage === "failed")).toBe(true);
    e.setProjectPaused("web", false);
    await settle();
    expect(titles(s, "pw")).toEqual(["from one"]);
  });

  it("holds work already taken in", async () => {
    const { e, s, settle } = engine();
    const id = s.createWork({ pipeline: "pw", origin: { connector: "acct", ref: "x" }, title: "held", triageWorker: "t" });
    e.setProjectPaused("web", true);
    await settle();
    expect(s.work(id)!.stage).toBe("intake");
    expect(e.pausedProjects).toEqual(["web"]);
  });

  it("forgets the pause when the project is removed", async () => {
    const { e, run } = engine();
    e.setProjectPaused("ops", true);
    expect((await run("project.remove", { id: "ops" })).ok).toBe(true);
    expect(e.pausedProjects).toEqual([]);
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

describe("an app-wide notice limited to a project", () => {
  it("is sent for that project's pipelines only", async () => {
    const { s, settle } = engine();
    s.setSetting("notifications", [
      { id: "web-fail", on: ["failed"], connector: "acct", tool: "send", input: { text: "web: {{pipeline}} {{title}}" }, pipelines: [], projects: ["web"], enabled: true },
    ]);
    await settle();
    expect(s.listWork().every((w) => w.stage === "failed")).toBe(true);
    expect(st.sent.length).toBe(1);
    expect(st.sent[0]).toMatch(/^web: .*from one$/);
  });
});

describe("the GitHub connector", () => {
  it("is only the sign-in: a pipeline names its repos, and an older connector's repos still work", async () => {
    const github = (await import("../src/connectors/github.js")).default;
    const z = (await import("zod")).z;
    // A connector needs no repos now.
    const account = github.configSchema!(z).parse({}) as { repos: unknown[]; order: string[] };
    expect(account.repos).toEqual([]);
    const use = github.pipelineSchema!(z).parse({ repos: [{ repo: "octo/site", path: "C:/src/site" }] });
    const mine = github.forPipeline!({ ...account, order: ["octo/tools#3", "octo/site#1"] }, use) as { repos: { repo: string; path?: string }[]; order: string[] };
    expect(mine.repos.map((r) => [r.repo, r.path])).toEqual([["octo/site", "C:/src/site"]]);
    expect(mine.order).toEqual(["octo/site#1"]);
    // A pipeline that names none keeps the connector's own list.
    const old = { ...account, repos: [{ repo: "octo/old" }] };
    expect(github.forPipeline!(old, github.pipelineSchema!(z).parse({}))).toBe(old);
    expect(github.pipelineSchema!(z).safeParse({ repos: [{ repo: "not a repo" }] }).success).toBe(false);
  });

  it("the GitHub template puts the repos on the pipeline", async () => {
    const { githubPipeline } = await import("../src/core/templates.js");
    const made = githubPipeline("site", { name: "Site", github: { repos: [{ repo: "octo/site" }], token: "gh" } });
    expect(made.connectors[0]!.config).toEqual({ token: "gh" });
    expect(made.pipelines[0]!.uses).toEqual({ "site-github": { repos: [{ repo: "octo/site" }] } });
  });
});
