import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { stringify as stringifyYaml } from "yaml";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch, type CommandTable } from "../src/host/commands.js";
import { Designer, designCommands, secretProblems } from "../src/host/designer.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, defineWorker, type ProviderRunRequest } from "../src/sdk/index.js";

/**
 * Design a pipeline: the chat's AI writes a draft through its own tools only, the draft is checked
 * with a dry-run import, and only the owner's Import makes anything (with automation off).
 */

type Step = { tool: string; args?: unknown };
const st = {
  runs: [] as ProviderRunRequest[],
  /** Tool calls the fake AI makes on each run, in order. */
  script: [] as Step[],
  results: [] as { tool: string; ok: boolean; value: unknown }[],
  engine: null as Engine | null,
  /** When set, a run waits for it before replying. */
  gate: null as Promise<void> | null,
};

const tickets = defineConnector({
  kind: "connector",
  type: "dz-tickets",
  title: "Tickets",
  secrets: ["apiKey"],
  configSchema: (z) => z.object({ project: z.string() }),
  create: () => ({ tools: () => [], call: async () => ({}) }),
});
const provider = defineProvider({
  kind: "provider",
  type: "dz-ai",
  title: "AI",
  create: () => ({
    ask: async () => ({ value: {} }),
    run: async (req) => {
      st.runs.push(req);
      if (st.gate) await st.gate;
      const token = req.mcpServers.nightshift?.env?.NIGHT_SHIFT_BRIDGE_TOKEN;
      for (const s of st.script) {
        try {
          const value = await st.engine!.bridges.call(token, s.tool, s.args ?? {});
          st.results.push({ tool: s.tool, ok: true, value });
        } catch (e) {
          st.results.push({ tool: s.tool, ok: false, value: (e as Error).message });
        }
      }
      req.onEvent({ type: "text", text: "here is a question" });
      return { text: "What should it watch?", sessionId: req.sessionId, usage: { costSource: "vendor" as const, costUsd: 0 } };
    },
  }),
});
const triage = defineWorker({ kind: "worker", name: "dz-triage", title: "T", role: "triage", triage: async () => ({ kind: "close", reason: "x" }) });
const builder = defineWorker({ kind: "worker", name: "dz-builder", title: "B", role: "builder", secrets: ["deployKey"], build: async () => ({ kind: "done", result: { kind: "doc", data: {} } }) });

const goodDoc = () => ({
  nightShift: 1,
  connectors: [{ id: "dz-src", name: "Source", type: "dz-tickets", config: { project: "P" } }],
  workers: [
    { id: "dz-triage", name: "Triage", role: "triage", module: "dz-triage", automation: true, grants: [{ connector: "dz-src", access: "read" }] },
    { id: "dz-builder", name: "Builder", role: "builder", module: "dz-builder", automation: true, accepts: [{ type: "doc" }], grants: [{ connector: "dz-src", access: "write" }] },
  ],
  pipelines: [{ id: "dz", name: "Docs", automation: true, triage: "dz-triage", intake: [{ connector: "dz-src", query: {}, intervalSec: 300 }], routes: [{ type: "doc", builder: "dz-builder" }] }],
  secrets: [{ scope: "connector", id: "dz-src", name: "apiKey" }],
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function setup({ withProvider = true } = {}) {
  Object.assign(st, { runs: [], script: [], results: [], gate: null });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-design-"));
  dirs.push(home);
  const db = new DatabaseSync(path.join(home, "t.db"));
  dbs.push(db);
  const r = new Registry();
  for (const m of [tickets, provider, triage, builder]) r.register(m);
  const topics: { topic: string; data: any }[] = [];
  const publish = (topic: string, data: unknown) => void topics.push({ topic, data });
  const e = new Engine({ db, home, registry: r, secrets: new MemorySecrets(), clock: () => 1_000_000, publish });
  st.engine = e;
  if (withProvider) e.store.putConfig("provider", { id: "ai", name: "AI", type: "dz-ai", config: {}, isDefault: true });
  const bridge = () => ({ command: "node", args: ["bridge.js"], env: { NIGHT_SHIFT_PIPE: "pipe" } });
  let table: CommandTable = {};
  const dz = new Designer({ engine: e, home, table: () => table, publish, bridge });
  table = { ...engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} }), ...designCommands(dz) };
  const cmd = async (name: string, args: object = {}) => {
    const res = (await dispatch(table, name, args, { origin: "ui" })) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  return { e, dz, home, cmd, topics };
}

describe("design a pipeline", () => {
  it("hands the AI modules and the catalog in parts small enough for one tool result", async () => {
    const { catalogParts } = await import("../src/host/designer.js");
    const { overview, parts } = catalogParts();
    expect(overview).toContain("## The pipeline file");
    expect(overview.length).toBeLessThan(20_000);
    for (const [name, part] of parts) expect(part.length, name).toBeLessThan(20_000);
    for (const name of ["slack", "generic-triage", "reply-builder", "slack-questions-to-replies"]) expect(parts.has(name), name).toBe(true);

    const { cmd, dz } = setup();
    const c = await cmd("design.start");
    st.script = [
      { tool: "read_catalog" },
      { tool: "read_catalog", args: { parts: ["slack", "nope"] } },
      { tool: "list_modules", args: { names: ["dz-tickets", "nope"] } },
    ];
    await cmd("design.say", { id: c.id, text: "hi" });
    await dz.idle();
    const [index, some, mods] = st.results.map((r) => r.value) as [string, string, any];
    expect(index).toContain("## Parts");
    expect(index).toContain("`slack`: Slack");
    expect(index.length).toBeLessThan(25_000);
    expect(some).toMatch(/^### `slack`: Slack/);
    expect(some).toContain("No part named `nope`");
    expect(mods.types).toHaveLength(1);
    expect(mods.types[0]).toMatchObject({ name: "dz-tickets", schema: expect.any(Object) });
    expect(mods.unknown).toEqual(["nope"]);
  });

  it("says so when no AI provider is set up", async () => {
    const { cmd } = setup({ withProvider: false });
    const shown = await cmd("design.show");
    expect(shown).toMatchObject({ chat: null, providers: 0 });
    const c = await cmd("design.start");
    await expect(cmd("design.say", { id: c.id, text: "hi" })).rejects.toThrow(/No AI provider is set up/);
  });

  it("draft → dry run → the owner's Import, with automation off", async () => {
    const { e, dz, home, cmd, topics } = setup();
    const c = await cmd("design.start");

    // First turn: the AI looks around and writes a draft that doesn't pass yet.
    const bad = goodDoc();
    bad.pipelines[0]!.triage = "nobody";
    st.script = [{ tool: "list_existing" }, { tool: "list_modules" }, { tool: "list_templates" }, { tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(bad) } }, { tool: "list_slack_channels" }];
    await cmd("design.say", { id: c.id, text: "Watch my tickets and write docs" });
    await dz.idle();
    const first = st.runs[0]!;
    expect(first.resume).toBe(false);
    expect(first.tools).toEqual([]);
    expect(first.allowedTools.every((t) => t.startsWith("mcp__nightshift__"))).toBe(true);
    expect(first.model).toBeUndefined();
    expect(first.system).toContain("Design a Night Shift pipeline");
    expect(first.system).toContain("Running inside the Night Shift app");
    expect(st.results.map((x) => x.ok)).toEqual([true, true, true, true, true]);
    expect(st.results[4]!.value).toMatchObject({ note: expect.stringMatching(/No Slack connector/) });
    expect(first.system).toContain("Write Slack channels by name");
    const mods = st.results[1]!.value as { types: { kind: string; name: string; schema?: unknown }[] };
    expect(mods.types.some((t) => t.kind === "provider")).toBe(false);
    expect(mods.types.map((t) => t.name).sort()).toEqual(["dz-builder", "dz-tickets", "dz-triage"]);
    expect(mods.types.some((t) => t.schema)).toBe(false); // the index alone; settings come by name
    expect(st.results[3]!.value).toMatchObject({ check: "failed", error: expect.stringMatching(/Triage worker "nobody"/) });
    let shown = await cmd("design.show", { id: c.id });
    expect(shown.chat.draft).toMatchObject({ id: "dz", ok: false });
    expect(shown.chat.messages.map((m: any) => m.who)).toEqual(["you", "ai"]);
    await expect(cmd("design.import", { id: c.id })).rejects.toThrow(/doesn't pass/);
    expect(topics.some((t) => t.topic === "design.event" && t.data.chat === c.id && t.data.text === "here is a question")).toBe(true);
    expect(e.bridges.size).toBe(0); // the run's token is gone

    // Second turn resumes the same session; the fixed draft passes and nothing is made yet.
    st.script = [{ tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(goodDoc()) } }];
    await cmd("design.say", { id: c.id, text: "Use project P" });
    await dz.idle();
    expect(st.runs[1]).toMatchObject({ resume: true, sessionId: first.sessionId, cwd: first.cwd });
    expect(st.results.at(-1)!.value).toMatchObject({ check: expect.stringMatching(/passed/) });
    const file = path.join(home, "pipelines", "dz.night-shift.yml");
    expect(fs.existsSync(file)).toBe(true);
    expect(e.store.listConfig("pipeline")).toEqual([]);
    expect(e.store.listConfig("worker")).toEqual([]);
    shown = await cmd("design.show", { id: c.id });
    expect(shown.chat.draft.ok).toBe(true);
    expect(shown.chat.draft.summary).toMatchObject({
      pipelines: [{ id: "dz", name: "Docs", watches: ["dz-src"], kinds: ["doc"] }],
      workers: expect.arrayContaining([expect.objectContaining({ id: "dz-builder", writes: ["dz-src"] })]),
    });
    expect(shown.chat.draft.summary.secrets).toEqual(
      expect.arrayContaining([
        { scope: "connector", id: "dz-src", name: "apiKey" },
        { scope: "worker", id: "dz-builder", name: "deployKey" },
      ]),
    );

    // The owner clicks Import: made, all with automation off, though the file says on.
    const imp = await cmd("design.import", { id: c.id });
    expect(imp.pipelines).toEqual(["dz"]);
    expect(e.store.getConfig("pipeline", "dz")!.automation).toBe(false);
    expect(e.store.getConfig("worker", "dz-triage")!.automation).toBe(false);
    expect(e.store.getConfig("worker", "dz-builder")!.automation).toBe(false);
    expect(e.store.getConfig("connector", "dz-src")).toBeTruthy();
    await expect(cmd("design.import", { id: c.id })).rejects.toThrow(/already imported/);
  });

  it("the AI can't import, write elsewhere, or put secrets in the file", async () => {
    const { e, dz, home, cmd } = setup();
    const c = await cmd("design.start");
    const leaky = goodDoc();
    (leaky.connectors[0]!.config as Record<string, unknown>).token = "hunter2";
    st.script = [
      { tool: "nightshift_pipeline_import", args: {} },
      { tool: "write_draft", args: { id: "../evil", yaml: stringifyYaml(goodDoc()) } },
      { tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(leaky) } },
      { tool: "write_draft", args: { id: "dz", yaml: stringifyYaml({ ...goodDoc(), secrets: [{ scope: "connector", id: "dz-src", name: "apiKey", value: "x" }] }) } },
    ];
    await cmd("design.say", { id: c.id, text: "go" });
    await dz.idle();
    expect(st.results.map((x) => x.ok)).toEqual([false, false, false, false]);
    expect(st.results[0]!.value).toMatch(/No tool/);
    expect(st.results[1]!.value).toMatch(/lower-case/);
    expect(st.results[2]!.value).toMatch(/no secret values/);
    expect(st.results[3]!.value).toMatch(/only scope, id and name/);
    expect(fs.existsSync(path.join(home, "pipelines"))).toBe(false);
    expect(e.store.listConfig("pipeline")).toEqual([]);

    // Pasting a key into the chat is refused before it reaches the AI.
    await expect(cmd("design.say", { id: c.id, text: "my token is ghp_abcdefghijklmnopqrstuvwxyz0123" })).rejects.toThrow(/Don't paste secrets/);
    expect(st.runs).toHaveLength(1);
  });

  it("imports only the draft you reviewed", async () => {
    const { e, dz, home, cmd } = setup();
    const c = await cmd("design.start");
    st.script = [{ tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(goodDoc()) } }];
    await cmd("design.say", { id: c.id, text: "go" });
    await dz.idle();
    // The file changes after its summary was shown: Import stops and shows the new summary instead.
    const edited = goodDoc();
    edited.pipelines[0]!.name = "Edited";
    fs.writeFileSync(path.join(home, "pipelines", "dz.night-shift.yml"), stringifyYaml(edited));
    await expect(cmd("design.import", { id: c.id })).rejects.toThrow(/changed since you reviewed it/);
    expect(e.store.listConfig("pipeline")).toEqual([]);
    const shown = await cmd("design.show", { id: c.id });
    expect(shown.chat.draft.summary.pipelines[0].name).toBe("Edited");
    // Clicking Import again imports what is now shown.
    await cmd("design.import", { id: c.id });
    expect(e.store.getConfig("pipeline", "dz")!.name).toBe("Edited");
  });

  it("cleans up chat folders", async () => {
    const { e, dz, home, cmd } = setup();
    const dir = path.join(home, "designer");
    const a = await cmd("design.start");
    await cmd("design.say", { id: a.id, text: "go" });
    await dz.idle();
    expect(fs.existsSync(path.join(dir, a.id))).toBe(true);

    // A new chat replaces the old one and its folder.
    const b = await cmd("design.start");
    expect(fs.existsSync(path.join(dir, a.id))).toBe(false);
    await expect(cmd("design.show", { id: a.id })).rejects.toThrow(/gone/);

    // One replaced while replying keeps its folder until the reply ends.
    let release!: () => void;
    st.gate = new Promise((r) => (release = r));
    await cmd("design.say", { id: b.id, text: "go" });
    await cmd("design.start");
    expect(fs.existsSync(path.join(dir, b.id))).toBe(true);
    release();
    await dz.idle();
    expect(fs.existsSync(path.join(dir, b.id))).toBe(false);

    // After a restart, leftover chat folders go; anything not named like a chat stays.
    const orphan = path.join(dir, "0b6a3c1e-1111-4222-8333-944455556666");
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, "transcript.jsonl"), "{}");
    fs.mkdirSync(path.join(dir, "notes"));
    new Designer({ engine: e, home, table: () => ({}), publish: () => {}, bridge: () => null });
    expect(fs.existsSync(orphan)).toBe(false);
    expect(fs.existsSync(path.join(dir, "notes"))).toBe(true);
  });

  it("won't overwrite a file it didn't write", async () => {
    const { dz, home, cmd } = setup();
    fs.mkdirSync(path.join(home, "pipelines"), { recursive: true });
    fs.writeFileSync(path.join(home, "pipelines", "dz.night-shift.yml"), "mine");
    const c = await cmd("design.start");
    st.script = [{ tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(goodDoc()) } }];
    await cmd("design.say", { id: c.id, text: "go" });
    await dz.idle();
    expect(st.results[0]).toMatchObject({ ok: false, value: expect.stringMatching(/already exists/) });
    expect(fs.readFileSync(path.join(home, "pipelines", "dz.night-shift.yml"), "utf8")).toBe("mine");
  });

  it("finds secret values by name and by shape", () => {
    expect(secretProblems(stringifyYaml(goodDoc()))).toEqual([]);
    expect(secretProblems("nightShift: 1\nconnectors:\n  - config:\n      apiKey: abc\n")).toHaveLength(1);
    expect(secretProblems("nightShift: 1\nworkers:\n  - config:\n      note: sk-ant-abcdefghijklmnopqrstu\n")).toHaveLength(1);
  });

  it("lets settings that name a secret through, but not ones that hold a value", () => {
    const script = (block: string) => `nightShift: 1\nconnectors:\n  - id: s\n    type: script\n    config:\n      command: node\n      ${block}:\n        API_KEY: token\n        PASSWORD: password\n`;
    expect(secretProblems(script("secretEnv"))).toEqual([]);
    expect(secretProblems(script("env"))).toHaveLength(2);
  });

  it("passes every template and preset", async () => {
    const { TEMPLATES } = await import("../src/core/templates.js");
    const { BUILTINS } = await import("../src/builtin/index.js");
    const { stringify } = await import("yaml");
    for (const t of TEMPLATES) {
      const values: Record<string, unknown> = {};
      for (const f of t.fields) values[f.name] = f.default ?? (f.kind === "list" ? ["x"] : f.kind === "rows" ? [] : f.kind === "choice" ? Object.keys(f.options ?? {})[0] : "x");
      expect(secretProblems(stringify({ nightShift: 1, ...t.build("t", values as never) })), t.id).toEqual([]);
    }
    for (const m of BUILTINS)
      if (m.kind === "worker") for (const p of m.presets ?? []) expect(secretProblems(stringify({ nightShift: 1, workers: [{ config: p.config }] })), p.name).toEqual([]);
  });
});
