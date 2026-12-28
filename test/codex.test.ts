import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { startPipeServer } from "../src/host/pipe.js";
import codex, { defaultCommand, dropOptionalNulls, eventsOf, hasOpenMap, resetOf, strictSchema, toml, windowsSandbox } from "../src/providers/codex.js";
import { defineConnector } from "../src/sdk/index.js";
import { pipeName } from "../src/shared/home.js";

/**
 * The Codex provider against a fake `codex` (test/fixtures/fake-codex.mjs), with the real MCP
 * bridge (run from source through tsx) and the real pipe server.
 */

const FAKE = path.resolve("test/fixtures/fake-codex.mjs");
const BRIDGE = path.resolve("src/bridge/main.ts");
const TSX = import.meta.resolve("tsx");

const vault = defineConnector({
  kind: "connector",
  type: "vault",
  title: "Vault",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [{ name: "secret_word", access: "read", description: "Returns the secret word" }],
    call: async () => ({ word: "pineapple" }),
    intake: { poll: async () => ({ items: [], cursor: null }) },
  }),
});

interface Inv {
  args: string[];
  root: string[];
  apiKey: string | null;
  openaiKey: string | null;
  codexHome: string | null;
}

let dirs: string[] = [];
let cleanup: (() => void)[] = [];
const saved = { ...process.env };
afterEach(async () => {
  for (const c of cleanup) c();
  cleanup = [];
  process.env = { ...saved };
  await new Promise((r) => setTimeout(r, 100));
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  dirs = [];
});

async function setup(opts: { providerCfg?: object; secrets?: MemorySecrets } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-codex-"));
  dirs.push(home);
  const log = path.join(home, "fake.log");
  process.env.FAKE_CODEX_LOG = log;
  process.env.FAKE_CODEX_SESSIONS = path.join(home, "threads");
  const db = new DatabaseSync(path.join(home, "t.db"));
  const pipe = pipeName(home, true);
  const secrets = opts.secrets ?? new MemorySecrets();
  const reg = new Registry();
  for (const m of [codex, vault]) reg.register(m);
  let engine!: Engine;
  const make = () =>
    (engine = new Engine({
      db,
      home,
      registry: reg,
      secrets,
      bridge: () => ({ command: process.execPath, args: ["--import", TSX, BRIDGE], env: { NIGHT_SHIFT_PIPE: pipe } }),
    }));
  make();
  const server: net.Server = await startPipeServer(pipe, "install-token", () => ({}), async (tok, op, a: any) =>
    op === "list" ? engine.bridges.list(tok) : engine.bridges.call(tok, a.name, a.args),
  );
  cleanup.push(() => server.close(), () => db.isOpen && db.close());
  const s = engine.store;
  s.putConfig("provider", { id: "cx", name: "Codex", type: "codex", config: { command: [process.execPath, FAKE], passEnv: ["FAKE_CODEX_*"], ...opts.providerCfg }, isDefault: true });
  s.putConfig("connector", { id: "vault", name: "Vault", type: "vault", config: {}, enabled: true });
  let n = 0;
  const item = (prompt: string) => {
    const id = `p${++n}`;
    s.putConfig("pipeline", {
      id,
      name: id,
      running: false,
      retries: [60, 600],
      triggers: [{ id: "in", kind: "connector", connector: "vault" }],
      steps: [{ id: "b", name: "Build", kind: "build", mode: "agent", prompt, grants: [{ connector: "vault" }] }],
      edges: [{ from: "in", to: "b" }],
    } as never);
    return engine.testItem(id, undefined, { title: "t", body: "nothing to see" });
  };
  const all = (): Inv[] => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
  const invocations = () => all().filter((i) => i.args[0] === "exec");
  const beating = () => fs.existsSync(log + ".beat") && Date.now() - fs.statSync(log + ".beat").mtimeMs < 500;
  cleanup.unshift(() => void engine.shutdown(0));
  const until = async (f: () => boolean, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!f()) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const lastRun = (id: number) => {
    const r = engine.runs.stepRuns(id).filter((x) => x.step === "b").at(-1)!;
    return JSON.parse(JSON.parse(r.result!).text);
  };
  const branch = (id: number) => engine.runs.branches(id)[0]!;
  return { home, db, s, secrets, get engine() { return engine; }, make, item, invocations, until, beating, lastRun, branch };
}

const opt = (args: string[], n: string) => {
  const i = args.indexOf(n);
  return i >= 0 ? args[i + 1] : undefined;
};

describe("Codex provider", () => {
  it("ask sends a strict schema, drops the nulls it allowed, and keeps parent API keys out of subscription runs", async () => {
    process.env.CODEX_API_KEY = "sk-parent-should-not-leak";
    process.env.OPENAI_API_KEY = "sk-parent-should-not-leak";
    const t = await setup({ providerCfg: { codexHome: path.join(os.tmpdir(), "ns-codex-home-b") } });
    dirs.push(path.join(os.tmpdir(), "ns-codex-home-b"));
    const v = await t.engine.ai.ask<{ kind: string; note?: string }>(
      undefined,
      { prompt: 'ASK:{"kind":"doc","note":null}', schema: (z) => z.object({ kind: z.string(), note: z.string().optional() }) },
      {},
    );
    expect(v).toEqual({ kind: "doc" });
    const [inv] = t.invocations();
    expect(inv!.apiKey).toBeNull();
    expect(inv!.openaiKey).toBeNull();
    expect(inv!.codexHome).toBe(path.join(os.tmpdir(), "ns-codex-home-b"));
    expect(inv!.args).toEqual(expect.arrayContaining(["--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "approval_policy=\"never\""]));
    expect(opt(inv!.args, "-s")).toBe("read-only");
    expect(inv!.args).toContain('cli_auth_credentials_store="file"');
    const rec = t.db.prepare("SELECT * FROM ai_calls").all() as any[];
    expect(rec[0]).toMatchObject({ kind: "ask", provider: "cx", ok: 1, input_tokens: 6, cache_read: 4, output_tokens: 5, cost_source: "api-equivalent" });
  });

  it("API-key mode passes the saved key as CODEX_API_KEY to that child only, and fails clearly without one", async () => {
    const secrets = new MemorySecrets();
    const t = await setup({ providerCfg: { auth: "api_key" }, secrets });
    await expect(t.engine.ai.ask(undefined, { prompt: "x", schema: (z) => z.object({ kind: z.string() }) }, {})).rejects.toThrow(/no(ne is)? saved/i);
    t.engine.ai.reset("cx");
    await secrets.set("provider:cx:apiKey", "sk-test-key");
    await t.engine.ai.ask(undefined, { prompt: "x", schema: (z) => z.object({ kind: z.string() }) }, {});
    expect(t.invocations().at(-1)!.apiKey).toBe("sk-test-key");
    expect(process.env.CODEX_API_KEY).toBeUndefined();
  });

  it("a run whose folder is read only works in its scratch folder, the only one its sandbox writes", async () => {
    const t = await setup();
    const checkout = fs.mkdtempSync(path.join(os.tmpdir(), "ns-cx-co-"));
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "ns-cx-sc-"));
    try {
      await t.engine.ai.run(
        undefined,
        { prompt: "look", cwd: checkout, scratchDir: scratch, writeDirs: [scratch], sessionId: "00000000-0000-4000-8000-000000000001", resume: false, tools: ["Read", "Edit"], allowedTools: ["Read"], mcpServers: {}, transcriptPath: path.join(scratch, "t.jsonl"), dryRun: false, signal: new AbortController().signal, onEvent: () => {} },
        { task: "build" },
      );
      const args = t.invocations().at(-1)!.args;
      expect(args[args.indexOf("-C") + 1]).toBe(scratch);
      expect(args[args.indexOf("-s") + 1]).toBe("workspace-write");
    } finally {
      for (const d of [checkout, scratch]) fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it("an agent build reads through the bridge, writes in the folder's sandbox, and keeps a transcript", async () => {
    const t = await setup();
    const id = t.item("CALL:vault__secret_word:{}");
    t.engine.tick();
    await t.engine.idle();
    expect(t.s.work(id)!.stage).toBe("done");
    const r = t.lastRun(id);
    expect(r.listed).toEqual(["vault__secret_word"]);
    expect(r.results[0]).toContain("pineapple");
    expect(r.sandbox).toBe("workspace-write");
    // Without it, Codex on Windows refuses every command.
    if (process.platform === "win32") {
      const { args, temp } = t.invocations().at(-1)! as Inv & { temp: string };
      expect(args.join(" ")).toMatch(/windows\.sandbox="(elevated|unelevated|mxc)"/);
      // Its own Temp folder, gone when the run ends: the sandbox first goes through all of Temp.
      expect(path.basename(temp)).toMatch(/^ns-codex-/);
      expect(fs.existsSync(temp)).toBe(false);
    }
    expect(t.engine.bridges.size).toBe(0);
    const calls = t.engine.runs.toolCalls({ workId: id }) as { connector: string; tool: string }[];
    expect(calls.map((c) => `${c.connector}/${c.tool}`)).toEqual(["vault/secret_word"]);
    const inv = t.invocations().at(-1)!;
    const mcp = inv.args.find((a) => a.startsWith("mcp_servers.nightshift="))!;
    expect(mcp).toMatch(/required=true/);
    expect(mcp).toMatch(/default_tools_approval_mode="approve"/);
    expect(mcp).toMatch(/tool_timeout_sec=600/);
    // The bridge's token goes to the server by name: other programs can read a command line.
    expect(mcp).toContain('env_vars=["NIGHT_SHIFT_BRIDGE_TOKEN"]');
    expect(inv.args.join(" ")).not.toMatch(/BRIDGE_TOKEN"?=/);
    expect(inv.args).toContain('shell_environment_policy.exclude=["NIGHT_SHIFT_BRIDGE_TOKEN"]');
    const tdir = path.join(t.home, "transcripts", String(id));
    const files = fs.readdirSync(tdir).filter((f) => f.endsWith(".jsonl"));
    expect(files).toHaveLength(1);
    const txt = fs.readFileSync(path.join(tdir, files[0]!), "utf8");
    expect(txt).toContain("thread.started");
    expect(txt).toContain("nightshift_exit");
    expect(txt).not.toMatch(/NIGHT_SHIFT_BRIDGE_TOKEN/);
    // Night Shift's own session id is kept; the Codex thread is mapped to it.
    expect(files[0]).not.toBe(`${r.thread}.jsonl`);
    const map = JSON.parse(fs.readFileSync(path.join(t.home, "providers", "cx", "threads.json"), "utf8"));
    expect(map[files[0]!.slice(0, -6)].thread).toBe(r.thread);
    const rec = t.db.prepare("SELECT * FROM ai_calls WHERE kind = 'run'").get() as any;
    expect(rec).toMatchObject({ provider: "cx", ok: 1, session_id: files[0]!.slice(0, -6), input_tokens: 6, output_tokens: 5, cost_source: "api-equivalent" });
  }, 60_000);

  it("long instructions go in with the prompt, not on the command line", async () => {
    const t = await setup();
    const system = `Rules. ${"r".repeat(40_000)}`;
    const run = (over: object) =>
      t.engine.ai.run(
        undefined,
        { prompt: "look", system, cwd: t.home, sessionId: "00000000-0000-4000-8000-000000000002", resume: false, tools: ["Read"], allowedTools: ["Read"], mcpServers: {}, transcriptPath: path.join(t.home, "t.jsonl"), dryRun: false, signal: new AbortController().signal, onEvent: () => {}, ...over },
        { task: "build" },
      );
    const long = JSON.parse((await run({})).text);
    expect(long.developer).toBeNull();
    expect(long.prompt).toBe(`<instructions>\n${system}\n</instructions>\n\nlook`);
    expect(JSON.parse((await run({ system: "Rules.", env: { CODEX_HOME: "x", OPENAI_API_KEY: "sk-project" } })).text)).toMatchObject({ developer: "Rules.", prompt: "look" });
    // A project's variable can't move the run to another account.
    expect(t.invocations().at(-1)).toMatchObject({ openaiKey: null, codexHome: null });
  }, 30_000);

  it("a usage limit pauses the provider until Codex's reset time and holds the step without spending a retry", async () => {
    process.env.FAKE_CODEX_RESET = "Dec 9th, 2030 3:05 PM";
    const reset = new Date(2030, 11, 9, 15, 5).getTime();
    const t = await setup();
    const id = t.item("LIMIT");
    t.engine.tick();
    await t.engine.idle();
    const b = t.branch(id);
    expect(b.status).toBe("ready");
    expect(b.attempts).toBe(0);
    expect(b.reason).toMatch(/usage limit/);
    expect(t.engine.ai.pausedUntil("cx")).toBe(reset);
  }, 30_000);

  it("an outage reported by Codex holds the account, for a question and for a run, without spending a retry", async () => {
    const t = await setup();
    await expect(t.engine.ai.ask(undefined, { prompt: "APIDOWN", schema: (z) => z.object({ kind: z.string() }) }, {})).rejects.toMatchObject({ code: "unavailable" });
    expect(t.invocations()).toHaveLength(1);
    t.engine.ai.reset("cx");
    const id = t.item("APIDOWN");
    t.engine.tick();
    await t.engine.idle();
    expect(t.invocations()).toHaveLength(2);
    expect(t.branch(id)).toMatchObject({ status: "ready", attempts: 0 });
    // The account is left alone: a question isn't sent to it.
    await expect(t.engine.ai.ask(undefined, { prompt: "x", schema: (z) => z.object({ kind: z.string() }) }, {})).rejects.toMatchObject({ code: "unavailable" });
    expect(t.invocations()).toHaveLength(2);
  }, 30_000);

  it("after a restart, the run resumes the same Codex thread and counts only the new turn's usage", async () => {
    const t = await setup();
    const id = t.item("HANG");
    t.engine.tick();
    await t.until(() => fs.existsSync(path.join(t.home, "threads")) && fs.readdirSync(path.join(t.home, "threads")).length > 0);
    const thread = fs.readdirSync(path.join(t.home, "threads"))[0]!;
    await t.engine.shutdown(3000);
    await t.until(() => !t.beating(), 5000);

    t.make().recover();
    expect(t.s.work(id)!.stage).toBe("running");
    expect(t.s.listNeeds({ open: true, workId: id })).toHaveLength(0);
    t.engine.tick();
    await t.engine.idle();
    const again = t.invocations().at(-1)!;
    expect(opt(again.args, "resume")).toBe(thread);
    const r = t.lastRun(id);
    expect(r).toMatchObject({ resumed: true, thread });
    expect(r.prompt).toMatch(/You were interrupted/);
    expect(t.s.work(id)!.stage).toBe("done");
    // The fake's thread total after this turn is 10/5 (the hung turn never finished): all of it is this run's.
    const rec = t.db.prepare("SELECT * FROM ai_calls WHERE kind = 'run' AND ok = 1").get() as any;
    expect(rec).toMatchObject({ input_tokens: 6, output_tokens: 5 });
  }, 60_000);

  it("a session that never got a Codex thread starts fresh", async () => {
    const t = await setup();
    const id = t.item("HANG_EARLY");
    t.engine.tick();
    await t.until(() => t.invocations().length > 0 && t.beating());
    await t.engine.shutdown(3000);
    await t.until(() => !t.beating(), 5000);

    t.make().recover();
    t.engine.tick();
    await t.engine.idle();
    const after = t.invocations().slice(1);
    expect(after).toHaveLength(1);
    expect(after[0]!.args).not.toContain("resume");
    expect(t.lastRun(id)).toMatchObject({ resumed: false });
    expect(t.s.work(id)!.stage).toBe("done");
  }, 60_000);

  it("reports the saved account's CLI version to provider settings", async () => {
    const command = [process.execPath, "-e", "console.log('codex-cli 0.177.3')", "--"];
    const { engine, home } = await setup({ providerCfg: { command } });
    const commands = engineCommands({ engine, home, modulesDir: "", reloadModules: async () => {} });
    expect(await dispatch(commands, "provider.program", { name: "cx" }, { origin: "ui" })).toMatchObject({
      ok: true, result: { file: process.execPath, version: "codex-cli 0.177.3" },
    });
  });

  it("reads its sign-in and lists the models Codex offers", async () => {
    const t = await setup();
    expect((await t.engine.ai.checkStatus(true, "cx")).cx).toMatchObject({ ok: true, detail: "Logged in using ChatGPT" });
    process.env.FAKE_CODEX_SIGNED_OUT = "1";
    expect((await t.engine.ai.checkStatus(true, "cx")).cx).toMatchObject({ ok: false, detail: expect.stringMatching(/isn't signed in/) });
    const models = await t.engine.ai.models("cx", true);
    expect(models.map((m) => m.id)).toEqual(["fake-small", "fake-big"]);
    expect(models[1]).toMatchObject({ title: "Fake Big", capabilities: ["agent", "ask", "vision", "long-context"] });
  });
});

describe("Codex helpers", () => {
  it("strictSchema closes objects and makes optional properties nullable; dropOptionalNulls undoes it", () => {
    const s = { type: "object", properties: { a: { type: "string" }, b: { type: "object", properties: { c: { type: "number" } } }, l: { type: "array", items: { type: "object", properties: { d: { type: "string" } }, required: [] } } }, required: ["a", "l"] };
    const strict = strictSchema(s);
    expect(strict.required).toEqual(["a", "b", "l"]);
    expect(strict.additionalProperties).toBe(false);
    expect(strict.properties.b.anyOf[1]).toEqual({ type: "null" });
    expect(strict.properties.b.anyOf[0]).toMatchObject({ required: ["c"], additionalProperties: false });
    expect(strict.properties.l.items).toMatchObject({ required: ["d"], properties: { d: { anyOf: [{ type: "string" }, { type: "null" }] } } });
    expect(dropOptionalNulls({ a: "x", b: null, l: [{ d: null }, { d: "y" }] }, s)).toEqual({ a: "x", l: [{}, { d: "y" }] });
  });

  it("open maps can't be asked", () => {
    expect(hasOpenMap({ type: "object", properties: { a: { type: "string" } } })).toBe(false);
    expect(hasOpenMap({ type: "object", properties: { m: { type: "object", additionalProperties: { type: "string" } } } })).toBe(true);
  });

  it("reads Codex's reset time", () => {
    const now = new Date(2026, 11, 8, 10, 0);
    expect(resetOf("You’ve hit your usage limit. Try again at 3:05 PM.", now)).toBe(new Date(2026, 11, 8, 15, 5).toISOString());
    expect(resetOf("You’ve hit your usage limit. Try again at 9:00 AM.", now)).toBe(new Date(2026, 11, 9, 9, 0).toISOString());
    expect(resetOf("…or try again at Dec 9th, 2026 3:05 PM.", now)).toBe(new Date(2026, 11, 9, 15, 5).toISOString());
    expect(resetOf("You’ve hit your usage limit. Try again later.", now)).toBeUndefined();
  });

  it.skipIf(process.platform !== "win32")("finds the Codex app's newest codex.exe when codex isn't on the PATH", async () => {
    const local = fs.mkdtempSync(path.join(os.tmpdir(), "ns-codex-app-"));
    dirs.push(local);
    const bin = path.join(local, "OpenAI", "Codex", "bin");
    for (const [b, age] of [["old111", 60_000], ["new222", 0]] as const) {
      fs.mkdirSync(path.join(bin, b), { recursive: true });
      const exe = path.join(bin, b, "codex.exe");
      fs.writeFileSync(exe, "");
      const t = new Date(Date.now() - age);
      fs.utimesSync(exe, t, t);
    }
    fs.mkdirSync(path.join(bin, "empty333"));
    expect(await defaultCommand({ PATH: "", LOCALAPPDATA: local })).toEqual([path.join(bin, "new222", "codex.exe")]);
    // With no runnable builds, preserve the PATH fallback.
    const onPath = path.join(local, "path");
    fs.mkdirSync(onPath);
    fs.writeFileSync(path.join(onPath, "codex.exe"), "");
    expect(await defaultCommand({ PATH: onPath, LOCALAPPDATA: local })).toEqual([path.join(onPath, "codex.exe")]);
    expect(await defaultCommand({ PATH: "" })).toEqual(["codex.exe"]);
  });

  it("takes the Windows sandbox the account chose, or the one that needs no set-up", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-codex-home-"));
    dirs.push(dir);
    const of = (text: string) => (fs.writeFileSync(path.join(dir, "config.toml"), text), windowsSandbox(dir));
    expect(windowsSandbox(path.join(dir, "none"))).toBe("unelevated");
    expect(of('model = "x"\r\n[windows]\r\nsandbox = "elevated"\r\n')).toBe("elevated");
    expect(of('windows.sandbox = "mxc" # mine\n')).toBe("mxc");
    expect(of('sandbox = "elevated"\n[windows]\n# sandbox = "mxc"\n[other]\nsandbox = "mxc"\n')).toBe("unelevated");
    expect(of('[windows]\nsandbox = "off"\n')).toBe("unelevated");
  });

  it("quotes TOML strings", () => {
    expect(toml('a "b"\n\\')).toBe('"a \\"b\\"\\n\\\\"');
    expect(toml("x\x7f")).toBe('"x\\u007F"');
  });

  it("turns Codex events into steps", () => {
    expect(eventsOf({ type: "item.completed", item: { type: "agent_message", text: "hi" } })).toEqual([{ type: "text", text: "hi" }]);
    expect(eventsOf({ type: "item.started", item: { type: "command_execution", command: "npm test" } })).toEqual([{ type: "tool", text: "Shell npm test" }]);
    expect(eventsOf({ type: "item.completed", item: { type: "file_change", changes: [{ path: "a.ts", kind: "update" }] } })).toEqual([{ type: "tool", text: "Edit update a.ts" }]);
    expect(eventsOf({ type: "turn.completed", usage: {} })).toEqual([]);
  });
});
