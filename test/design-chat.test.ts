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
import { defineConnector, defineFunction, defineProvider, type ProviderRunRequest } from "../src/sdk/index.js";

/**
 * Design a pipeline: the chat's AI writes a draft through its own tools only, the draft is checked
 * with a dry-run import, and only the owner's Import makes anything (pipelines arrive stopped).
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
  intakeQuery: (z) => z.object({}),
  create: () => ({ tools: () => [{ name: "get_ticket", access: "read", description: "Reads a ticket." }], call: async () => ({}), intake: { poll: async () => ({ items: [], cursor: null }) } }),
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
const sorter = defineFunction({ kind: "function", name: "dz-sorter", title: "Sorter", step: "decision", outputs: ["doc", "other"], run: async () => ({ output: "doc" }) });

/** The source connection is already on the machine (see the skipped test below for one the file brings). */
const SOURCE = { id: "dz-src", name: "Source", type: "dz-tickets", config: { project: "P" }, enabled: true };

const goodDoc = () => ({
  nightShift: 3,
  connectors: [{ id: "dz-src", name: "Source", type: "dz-tickets", config: { project: "P" } }],
  pipelines: [
    {
      id: "dz",
      name: "Docs",
      running: true,
      triggers: [{ id: "in", kind: "connector", connector: "dz-src", query: {}, intervalSec: 300 }],
      steps: [
        { id: "kind", name: "Kind", kind: "decision", method: "ai", prompt: "What is it? {{body}}", outputs: ["doc", "other"], grants: [{ connector: "dz-src" }] },
        { id: "write", name: "Write", kind: "build", mode: "text", prompt: "Write the doc: {{body}}" },
      ],
      edges: [
        { from: "in", to: "kind" },
        { from: "kind", output: "doc", to: "write" },
      ],
    },
  ],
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

function setup({ withProvider = true, withSource = true } = {}) {
  Object.assign(st, { runs: [], script: [], results: [], gate: null });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-design-"));
  dirs.push(home);
  const db = new DatabaseSync(path.join(home, "t.db"));
  dbs.push(db);
  const r = new Registry();
  for (const m of [tickets, provider, sorter]) r.register(m);
  const topics: { topic: string; data: any }[] = [];
  const publish = (topic: string, data: unknown) => void topics.push({ topic, data });
  const e = new Engine({ db, home, registry: r, secrets: new MemorySecrets(), clock: () => 1_000_000, publish });
  st.engine = e;
  if (withSource) e.store.putConfig("connector", SOURCE);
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
  e.store.putConfig("project", { id: "docs-work", name: "Docs work" });
  return { e, dz, home, cmd, topics };
}

describe("design a pipeline", () => {
  it("hands the AI modules and the catalog in parts small enough for one tool result", async () => {
    const { catalogParts } = await import("../src/host/designer.js");
    const { overview, parts } = catalogParts();
    expect(overview).toContain("## The pipeline file");
    expect(overview.length).toBeLessThan(20_000);
    // A sample's part is its whole file, now with a description on every trigger and step and its declared requirements.
    // In characters. Raised from 25,000 when SDLC 2 (the largest, about 28,000) gained its assignment steps.
    for (const [name, part] of parts) expect(part.length, name).toBeLessThan(30_000);
    const { SAMPLES } = await import("../src/core/samples.js");
    for (const name of ["slack", "github", ...SAMPLES.map((x) => x.id)]) expect(parts.has(name), name).toBe(true);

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

  it("lets the AI see connection tools, code-host tools before a connection, and projects", async () => {
    const { parts } = (await import("../src/host/designer.js")).catalogParts();
    expect(parts.get("github")).toContain("- `create_pr` (writes)");
    expect(parts.get("azure-devops")).toContain("- `get_issue` (reads)");

    const { e, cmd, dz } = setup();
    e.registry.register((await import("../src/connectors/github.js")).default);
    const github = ((await cmd("module.list")).types as { name: string; tools: { name: string; access: string }[] | null }[]).find((t) => t.name === "github");
    expect(github?.tools?.map((t) => t.name)).toContain("merge_pr");
    const c = await cmd("design.start");
    st.script = [
      { tool: "list_tools", args: { connector: "dz-src" } },
      { tool: "list_tools", args: { connector: "nope" } },
      { tool: "list_modules", args: { names: ["dz-tickets"] } },
      { tool: "list_existing" },
    ];
    await cmd("design.say", { id: c.id, text: "hi" });
    await dz.idle();
    const [tools, missing, mods, existing] = st.results.map((r) => r.value) as any[];
    expect(tools).toEqual([{ name: "get_ticket", access: "read", description: "Reads a ticket.", input: null }]);
    expect(missing.error).toMatch(/Couldn't list nope's tools/);
    expect(mods.tools).toMatch(/dz-tickets depend on the connection: use list_tools/);
    expect(existing.projects).toEqual([{ id: "docs-work", name: "Docs work", repos: [] }]);
    expect(existing.connectors).toEqual([{ id: "dz-src", name: "Source", type: "dz-tickets" }]);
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
    bad.pipelines[0]!.edges.push({ from: "kind", output: "other", to: "nobody" });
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
    expect(mods.types.map((t) => t.name).sort()).toEqual(["dz-sorter", "dz-tickets"]);
    expect(mods.types.some((t) => t.schema)).toBe(false); // the index alone; settings come by name
    expect(st.results[3]!.value).toMatchObject({ check: "failed", error: expect.stringMatching(/nobody/) });
    let shown = await cmd("design.show", { id: c.id });
    expect(shown.chat.draft).toMatchObject({ id: "dz", ok: false });
    // It doesn't pass, but its YAML parsed: the card can still draw it (ids and wiring only).
    expect(shown.chat.draft.summary.pipelines[0].graph.edges).toContainEqual({ from: "kind", output: "other", to: "nobody" });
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
    shown = await cmd("design.show", { id: c.id });
    expect(shown.chat.draft.ok).toBe(true);
    expect(shown.chat.draft.summary).toMatchObject({ pipelines: [{ id: "dz", name: "Docs", steps: 2, errors: [] }], connectors: [], presets: [] });
    expect(shown.chat.draft.summary.secrets).toEqual([{ scope: "connector", id: "dz-src", name: "apiKey" }]);
    const graph = shown.chat.draft.summary.pipelines[0].graph;
    expect(graph.steps).toHaveLength(2);
    expect(graph.triggers.length).toBeGreaterThan(0);
    // Only what the diagram reads: no settings, prompts or secret names.
    const allowed = new Set(["id", "name", "kind", "method", "function", "outputs", "rules", "else", "x", "y", "connector"]);
    for (const x of [...graph.triggers, ...graph.steps]) for (const k of Object.keys(x)) expect(allowed.has(k), k).toBe(true);
    expect(JSON.stringify(graph)).not.toContain("apiKey");

    // The owner clicks Import: the pipeline arrives stopped, though the file says running.
    const imp = await cmd("design.import", { id: c.id, project: "docs-work" });
    expect(imp.pipelines).toEqual(["dz"]);
    expect(e.store.getConfig("pipeline", "dz")!.running).toBe(false);
    expect(e.store.getConfig("connector", "dz-src")).toBeTruthy();
    await expect(cmd("design.import", { id: c.id })).rejects.toThrow(/already imported as dz/);
    expect((await cmd("design.show", { id: c.id })).chat.imported).toMatchObject({ pipelines: ["dz"] });

    // Deleted, the draft imports again in the same chat (#78).
    await cmd("pipeline.remove", { id: "dz" });
    expect((await cmd("design.show", { id: c.id })).chat.imported).toBeNull();
    const again = await cmd("design.import", { id: c.id, project: "docs-work" });
    expect(again.pipelines).toEqual(["dz"]);
    expect(e.store.getConfig("pipeline", "dz")).toBeTruthy();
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
    await cmd("design.import", { id: c.id, project: "docs-work" });
    expect(e.store.getConfig("pipeline", "dz")!.name).toBe("Edited");
  });

  it("cleans up chat folders", async () => {
    const { e, dz, home, cmd } = setup();
    const dir = path.join(home, "designer");
    const a = await cmd("design.start");
    await cmd("design.say", { id: a.id, text: "go" });
    await dz.idle();
    expect(fs.existsSync(path.join(dir, a.id))).toBe(true);

    // A new chat doesn't end the old one: an Assistant conversation can go back to its own.
    const b = await cmd("design.start");
    expect(fs.existsSync(path.join(dir, a.id))).toBe(true);
    expect((await cmd("design.show", { id: a.id })).chat.id).toBe(a.id);

    // Past 20 chats the oldest idle ones go, with their folders; one still replying stays.
    let release!: () => void;
    st.gate = new Promise((r) => (release = r));
    await cmd("design.say", { id: b.id, text: "go" });
    for (let i = 0; i < 20; i++) await cmd("design.start");
    await expect(cmd("design.show", { id: a.id })).rejects.toThrow(/gone/);
    expect(fs.existsSync(path.join(dir, a.id))).toBe(false);
    expect((await cmd("design.show", { id: b.id })).chat.replying).toBe(true);
    release();
    await dz.idle();

    // After a restart, leftover chat folders go; anything not named like a chat stays.
    const orphan = path.join(dir, "0b6a3c1e-1111-4222-8333-944455556666");
    fs.mkdirSync(orphan, { recursive: true });
    fs.writeFileSync(path.join(orphan, "transcript.jsonl"), "{}");
    fs.mkdirSync(path.join(dir, "notes"));
    new Designer({ engine: e, home, table: () => ({}), publish: () => {}, bridge: () => null });
    expect(fs.existsSync(orphan)).toBe(false);
    expect(fs.existsSync(path.join(dir, "notes"))).toBe(true);
  });

  it("picks up a conversation: the talk so far and the draft written earlier go with the first message", async () => {
    const { dz, home, cmd } = setup();
    // An earlier chat wrote the draft; then the app restarted.
    const a = await cmd("design.start");
    st.script = [{ tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(goodDoc()) } }];
    await cmd("design.say", { id: a.id, text: "go" });
    await dz.idle();

    const history = [
      { who: "you", text: "I want docs written for my tickets" },
      { who: "ai", text: "Night Shift can watch a ticket source. token ghp_abcdefghijklmnopqrstuvwxyz0123" },
      { who: "note", text: "ignored" },
    ];
    const c = await cmd("design.start", { history, draft: "dz" });
    // The draft is checked at once, so its card can show.
    expect(c.draft).toMatchObject({ id: "dz", ok: true });
    const edited = goodDoc();
    edited.pipelines[0]!.name = "Edited";
    st.script = [{ tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(edited) } }];
    await cmd("design.say", { id: c.id, text: "Call it Edited" });
    await dz.idle();
    const first = st.runs.at(-1)!;
    expect(first.resume).toBe(false);
    expect(first.prompt).toContain("Owner: I want docs written for my tickets");
    expect(first.prompt).toContain("Assistant: Night Shift can watch a ticket source.");
    expect(first.prompt).not.toContain("ghp_");
    expect(first.prompt).not.toContain("ignored");
    expect(first.prompt).toContain("dz.night-shift.yml");
    expect(first.prompt).toContain("name: Docs");
    expect(first.prompt.endsWith("The owner's message:\nCall it Edited")).toBe(true);
    // It may rewrite the draft it was given.
    expect(st.results.at(-1)).toMatchObject({ ok: true, value: { check: expect.stringMatching(/passed/) } });
    expect(fs.readFileSync(path.join(home, "pipelines", "dz.night-shift.yml"), "utf8")).toContain("Edited");

    // Later messages are just the message: the AI's session has the rest.
    await cmd("design.say", { id: c.id, text: "thanks" });
    await dz.idle();
    expect(st.runs.at(-1)).toMatchObject({ resume: true, prompt: "thanks" });

    // A draft that isn't there any more is left out; a bad id is refused.
    const gone = await cmd("design.start", { draft: "nope" });
    expect(gone.draft).toBeNull();
    await expect(cmd("design.start", { draft: "../x" })).rejects.toThrow(/draft is a draft's id/);
  });

  it("gives the AI the whole file of the pipelines the conversation is about, and reads any other", async () => {
    const { dz, cmd } = setup();
    await cmd("pipeline.import", { yaml: stringifyYaml(goodDoc()), dryRun: false, project: "docs-work" });

    const c = await cmd("design.start", { history: [{ who: "you", text: "Split this pipeline in two" }], pipelines: ["dz", "nope"], editing: "dz" });
    st.script = [
      { tool: "read_pipeline", args: { id: "dz" } },
      { tool: "read_pipeline", args: { id: "nope" } },
    ];
    await cmd("design.say", { id: c.id, text: "go" });
    await dz.idle();
    const first = st.runs.at(-1)!.prompt;
    // Steps, prompts and settings, not just the id and name.
    expect(first).toContain("existing pipeline dz");
    expect(first).toContain("What is it? {{body}}");
    expect(first).toContain("Write the doc: {{body}}");
    expect(first).toContain("unsaved changes");
    expect(first).not.toContain("existing pipeline nope");
    expect(first.endsWith("The owner's message:\ngo")).toBe(true);
    const [read, missing] = st.results.map((r) => r.value) as any[];
    expect(read.id).toBe("dz");
    expect(read.yaml).toContain("nightShift: 3");
    expect(read.yaml).toContain("What is it? {{body}}");
    expect(missing.error).toMatch(/Couldn't read pipeline nope/);

    // Only on screen: given as context, with a warning not to build on it unasked.
    const seen = await cmd("design.start", { onScreen: "dz" });
    await cmd("design.say", { id: seen.id, text: "watch my support channel" });
    await dz.idle();
    const screen = st.runs.at(-1)!.prompt;
    expect(screen).toContain("open on its canvas; it hasn't come up in the conversation");
    expect(screen).toContain("What is it? {{body}}");
    expect(screen).not.toContain("The conversation is about");

    // Started without a pipeline, the conversation stays as it was.
    const plain = await cmd("design.start");
    await cmd("design.say", { id: plain.id, text: "hi" });
    await dz.idle();
    expect(st.runs.at(-1)!.prompt).toBe("hi");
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
    expect(secretProblems("nightShift: 3\nconnectors:\n  - config:\n      apiKey: abc\n")).toHaveLength(1);
    expect(secretProblems("nightShift: 3\npipelines:\n  - steps:\n      - prompt: sk-ant-abcdefghijklmnopqrstu\n")).toHaveLength(1);
  });

  it("lets settings that name a secret through, but not ones that hold a value", () => {
    const script = (block: string) => `nightShift: 3\nconnectors:\n  - id: s\n    type: script\n    config:\n      command: node\n      ${block}:\n        API_KEY: token\n        PASSWORD: password\n`;
    expect(secretProblems(script("secretEnv"))).toEqual([]);
    expect(secretProblems(script("env"))).toHaveLength(2);
  });


  // src gap: pipeline.import (dryRun) checks a file's pipelines against the connections already on
  // the machine only, so a draft that brings its own connection fails with "doesn't exist" until
  // that connection is made. The check should count the file's new connectors. Unskip once it does.
  it("a draft that brings its own connection passes its check", async () => {
    const { dz, cmd } = setup({ withSource: false });
    const c = await cmd("design.start");
    st.script = [{ tool: "write_draft", args: { id: "dz", yaml: stringifyYaml(goodDoc()) } }];
    await cmd("design.say", { id: c.id, text: "go" });
    await dz.idle();
    expect(st.results[0]!.value).toMatchObject({ check: expect.stringMatching(/passed/) });
    const shown = await cmd("design.show", { id: c.id });
    expect(shown.chat.draft.summary.connectors).toEqual([{ id: "dz-src", name: "Source", type: "dz-tickets" }]);
  });
});
