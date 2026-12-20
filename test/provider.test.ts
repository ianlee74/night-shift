import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serveMcp } from "../src/bridge/mcp.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { startPipeServer } from "../src/host/pipe.js";
import claudeCode, { CLAUDE_MD_NOTE } from "../src/providers/claude-code.js";
import { defineConnector } from "../src/sdk/index.js";
import { pipeName } from "../src/shared/home.js";

/**
 * The Claude Code provider against a fake `claude` (test/fixtures/fake-claude.mjs), with the real
 * MCP bridge (run from source through tsx) and the real pipe server. Runs come from an agent build
 * step; its connections are read grants (only actions write).
 */

const FAKE = path.resolve("test/fixtures/fake-claude.mjs");
const BRIDGE = path.resolve("src/bridge/main.ts");
const TSX = import.meta.resolve("tsx");

let writes: unknown[] = [];
const vault = defineConnector({
  kind: "connector",
  type: "vault",
  title: "Vault",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [
      { name: "secret_word", access: "read", description: "Returns the secret word" },
      { name: "save_note", access: "write", description: "Saves a note", input: (z) => z.object({ text: z.string() }) },
    ],
    call: async (t, i) => (t === "secret_word" ? { word: "pineapple" } : (writes.push(i), { saved: true })),
    intake: { poll: async () => ({ items: [], cursor: null }) },
  }),
});

interface Inv {
  args: string[];
  pid: number;
  apiKey: string | null;
  configDir: string | null;
  addedClaudeMd: string | null;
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
beforeEach(() => {
  writes = [];
});

async function setup(opts: { providerCfg?: object; secrets?: MemorySecrets } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-prov-"));
  dirs.push(home);
  const log = path.join(home, "fake.log");
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_SESSIONS = path.join(home, "sessions");
  const db = new DatabaseSync(path.join(home, "t.db"));
  const pipe = pipeName(home, true);
  const secrets = opts.secrets ?? new MemorySecrets();
  const reg = new Registry();
  for (const m of [claudeCode, vault]) reg.register(m);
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
  s.putConfig("provider", { id: "cc", name: "Claude Code", type: "claude-code", config: { command: [process.execPath, FAKE], ...opts.providerCfg }, isDefault: true });
  s.putConfig("connector", { id: "vault", name: "Vault", type: "vault", config: {}, enabled: true });
  /** A pipeline whose one step is an agent build with the prompt given; returns a new item's id. */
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
  // Runs and asks only; the periodic sign-in check (`auth status`) is left out.
  const invocations = () => all().filter((i) => i.args[0] === "-p");
  /** Whether a hanging fake is still running (it touches a file every 100ms). */
  const beating = () => fs.existsSync(log + ".beat") && Date.now() - fs.statSync(log + ".beat").mtimeMs < 500;
  cleanup.unshift(() => void engine.shutdown(0));
  const until = async (f: () => boolean, ms = 15_000) => {
    const end = Date.now() + ms;
    while (!f()) {
      if (Date.now() > end) throw new Error("timed out waiting");
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  /** The last run's result text (the fake answers with JSON about what it saw). */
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

describe("Claude Code provider", () => {
  it("ask returns the structured answer and keeps a parent ANTHROPIC_API_KEY out of subscription runs", async () => {
    process.env.ANTHROPIC_API_KEY = "sk-parent-should-not-leak";
    const t = await setup({ providerCfg: { configDir: "C:\\cfg-b" } });
    const v = await t.engine.ai.ask<{ kind: string }>(undefined, { prompt: "classify", schema: (z) => z.object({ kind: z.string() }) }, {});
    expect(v).toEqual({ kind: "code" });
    const [inv] = t.invocations();
    expect(inv!.apiKey).toBeNull();
    expect(inv!.configDir).toBe("C:\\cfg-b");
    expect(inv!.args).toContain("--json-schema");
    expect(opt(inv!.args, "--tools")).toBe("");
    const rec = t.db.prepare("SELECT * FROM ai_calls").all() as any[];
    expect(rec[0]).toMatchObject({ kind: "ask", provider: "cc", ok: 1 });
  });

  it("API-key mode passes the saved key to that child only, and fails clearly without one", async () => {
    const secrets = new MemorySecrets();
    const t = await setup({ providerCfg: { auth: "api_key" }, secrets });
    await expect(t.engine.ai.ask(undefined, { prompt: "x", schema: (z) => z.object({ kind: z.string() }) }, {})).rejects.toThrow(/no(ne is)? saved/i);
    t.engine.ai.reset("cc");
    await secrets.set("provider:cc:apiKey", "sk-test-key");
    await t.engine.ai.ask(undefined, { prompt: "x", schema: (z) => z.object({ kind: z.string() }) }, {});
    expect(t.invocations().at(-1)!.apiKey).toBe("sk-test-key");
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined();
  });

  it("an agent build reads through the bridge with its grant, the call is logged on its step run, and a transcript is kept", async () => {
    const t = await setup();
    const id = t.item("CALL:vault__secret_word:{}");
    t.engine.tick();
    await t.engine.idle();
    expect(t.s.work(id)!.stage).toBe("done");
    const r = t.lastRun(id);
    expect(r.listed).toEqual(["vault__secret_word"]);
    expect(r.results[0]).toContain("pineapple");
    expect(r.allowed).toContain("mcp__nightshift__vault__secret_word");
    expect(r.tools).toBe("Read,Glob,Grep,Edit,Write");
    expect(t.engine.bridges.size).toBe(0);
    // The bridge's tool call is logged on the item.
    const calls = t.engine.runs.toolCalls({ workId: id }) as { connector: string; tool: string }[];
    expect(calls.map((c) => `${c.connector}/${c.tool}`)).toEqual(["vault/secret_word"]);
    const tdir = path.join(t.home, "transcripts", String(id));
    const files = fs.readdirSync(tdir).filter((f) => f.endsWith(".jsonl"));
    expect(files).toHaveLength(1);
    const txt = fs.readFileSync(path.join(tdir, files[0]!), "utf8");
    expect(txt).toContain("nightshift_exit");
    // The MCP config (which holds the run's token) is gone, and the token isn't in the transcript.
    const inv = t.invocations().at(-1)!;
    expect(fs.existsSync(opt(inv.args, "--mcp-config")!)).toBe(false);
    expect(txt).not.toMatch(/NIGHT_SHIFT_BRIDGE_TOKEN/);
  }, 60_000);

  // ENGINE BUG: aiRun opens the bridge with `worker: { ...grantee, stepRun: sr }`, but Bridges.call
  // reads `s.stepRun` from the session, so bridge tool calls are logged with step_run = NULL.
  // Fix: pass `stepRun: sr` at the top level of the bridges.open() session in engine.ts aiRun.
  it("an agent build's bridge tool calls are logged on its step run", async () => {
    const t = await setup();
    const id = t.item("CALL:vault__secret_word:{}");
    t.engine.tick();
    await t.engine.idle();
    const sr = t.engine.runs.stepRuns(id).find((x) => x.step === "b")!;
    const calls = t.engine.runs.toolCalls({ stepRun: sr.id }) as { connector: string; tool: string }[];
    expect(calls.map((c) => `${c.connector}/${c.tool}`)).toEqual(["vault/secret_word"]);
  }, 60_000);

  it("an AI step's grant is read only: write tools aren't offered, and a write call through the bridge is refused", async () => {
    const t = await setup();
    const id = t.item('CALL:vault__save_note:{"text":"nope"}');
    t.engine.tick();
    await t.engine.idle();
    const r = t.lastRun(id);
    expect(r.listed).toEqual(["vault__secret_word"]);
    expect(r.results[0]).toMatch(/No tool/);
    expect(writes).toEqual([]);
    expect(r.allowed).not.toContain("save_note");
  }, 60_000);

  it("a usage limit pauses the provider and holds the step without spending a retry", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    process.env.FAKE_CLAUDE_RESET = String(reset);
    const t = await setup();
    const id = t.item("LIMIT");
    t.engine.tick();
    await t.engine.idle();
    expect(t.s.work(id)!.stage).toBe("running");
    const b = t.branch(id);
    expect(b.status).toBe("ready");
    expect(b.attempts).toBe(0);
    // Looked at again within a minute, when routing can fail over; until then it waits.
    expect(b.not_before).toBeGreaterThan(Date.now());
    expect(b.not_before).toBeLessThanOrEqual(Date.now() + 60_000);
    expect(b.reason).toMatch(/usage limit/);
    expect(t.engine.ai.pausedUntil("cc")).toBe(reset * 1000);
    // Nothing else starts against that provider until the reset.
    const n = t.invocations().length;
    const id2 = t.item("CALL:vault__secret_word:{}");
    t.engine.tick();
    await t.engine.idle();
    expect(t.invocations().length).toBe(n);
    const b2 = t.branch(id2);
    expect(b2.reason).toMatch(/usage limit/);
    expect(b2.attempts).toBe(0);
    // With no failover, it's held until the reset.
    expect(b2.not_before).toBe(reset * 1000);
  }, 30_000);

  it("cancel stops a hung run and its process", async () => {
    const t = await setup();
    const id = t.item("HANG");
    t.engine.tick();
    await t.until(() => t.beating());
    t.engine.cancel(id);
    await t.engine.idle();
    await t.until(() => !t.beating(), 3000);
    expect(t.s.work(id)!.stage).toBe("cancelled");
    expect(t.engine.bridges.size).toBe(0);
  }, 30_000);

  it("a run, fresh or resumed, loads no settings files but keeps its folder's CLAUDE.md", async () => {
    const t = await setup({ providerCfg: { configDir: "C:\\cfg-b" } });
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ns-cwd-"));
    dirs.push(cwd);
    const req = (over: Record<string, unknown>) =>
      ({ prompt: "x", cwd, system: "Step rules.", sessionId: "s-x", resume: false, tools: ["Read"], allowedTools: ["Read"], mcpServers: {}, transcriptPath: path.join(t.home, "t.jsonl"), dryRun: false, signal: new AbortController().signal, onEvent: () => {}, ...over }) as never;
    const p = await claudeCode.create({ id: "cc", name: "cc", config: { command: [process.execPath, FAKE], auth: "subscription", timeoutMin: 1, configDir: "C:\\cfg-b" }, secret: async () => null, log: () => {} } as never);
    // A project variable can't turn the CLAUDE.md of added folders off.
    await p.run!(req({ addDirs: ["/lib", cwd], env: { CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: "0" } }));
    await p.run!(req({ resume: true }));
    await p.run!(req({ sessionId: "s-y", tools: [], allowedTools: [] }));
    const [first, again, noTools] = t.invocations();
    for (const inv of [first!, again!]) {
      expect(inv.args.filter((_, i) => inv.args[i - 1] === "--setting-sources")).toEqual([""]);
      expect(opt(inv.args, "--add-dir")).toBe(cwd);
      expect(inv.addedClaudeMd).toBe("1");
      expect(opt(inv.args, "--append-system-prompt")).toBe(`Step rules.\n\n${CLAUDE_MD_NOTE}`);
    }
    const i = first!.args.indexOf("--add-dir");
    expect(first!.args.slice(i + 1, i + 4)).toEqual([cwd, "/lib", "--setting-sources"]);
    expect(opt(again!.args, "--resume")).toBe("s-x");
    expect(opt(noTools!.args, "--append-system-prompt")).toBe("Step rules.");
  }, 30_000);

  it("after a restart, the run resumes the same session", async () => {
    const t = await setup();
    const id = t.item("HANG");
    t.engine.tick();
    await t.until(() => fs.existsSync(path.join(t.home, "sessions")) && fs.readdirSync(path.join(t.home, "sessions")).length > 0);
    const first = t.invocations()[0]!;
    const session = opt(first.args, "--session-id")!;
    await t.engine.shutdown(3000);
    await t.until(() => !t.beating(), 5000);

    // A config left by a run killed with the app (dead token inside) is swept on startup.
    const stale = path.join(t.home, "transcripts", String(id), "mcp-stale-1-1.json");
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, "{}");
    t.make().recover();
    expect(fs.existsSync(stale)).toBe(false);
    // An interrupted build doesn't run again on its own: it asks, and Retry resumes its session.
    expect(t.s.work(id)!.stage).toBe("needs_you");
    t.engine.tick();
    await t.engine.idle();
    expect(t.invocations().filter((x) => opt(x.args, "--resume"))).toHaveLength(0);
    retry(t, id);
    t.engine.tick();
    await t.engine.idle();
    const again = t.invocations().at(-1)!;
    expect(opt(again.args, "--resume")).toBe(session);
    const r = t.lastRun(id);
    expect(r).toMatchObject({ resumed: true });
    expect(r.prompt).toMatch(/You were interrupted/);
    expect(t.s.work(id)!.stage).toBe("done");
  }, 60_000);

  it("a resume of a session that was never written starts it fresh with the same id", async () => {
    const t = await setup();
    const id = t.item("HANG_EARLY");
    t.engine.tick();
    await t.until(() => t.invocations().length > 0);
    await new Promise((r) => setTimeout(r, 500));
    const session = opt(t.invocations()[0]!.args, "--session-id")!;
    await t.engine.shutdown(3000);

    t.make().recover();
    retry(t, id);
    t.engine.tick();
    await t.engine.idle();
    const after = t.invocations().slice(1);
    expect(opt(after[0]!.args, "--resume")).toBe(session);
    expect(opt(after[1]!.args, "--session-id")).toBe(session);
    expect(t.lastRun(id)).toMatchObject({ resumed: false });
    // The new session gets the step's own prompt, not just "carry on".
    expect(t.lastRun(id).prompt).toContain("HANG_EARLY");
    expect(t.s.work(id)!.stage).toBe("done");
  }, 60_000);

  it("a step held because every provider is paused starts a new session with its own prompt when the pause ends (#456)", async () => {
    const t = await setup();
    t.s.setSetting("provider.paused.cc", Date.now() + 3_600_000);
    const id = t.item("CALL:vault__secret_word:{}");
    t.engine.tick();
    await t.engine.idle();
    // Held: nothing ran, no retry used, the item still running.
    expect(t.invocations()).toHaveLength(0);
    expect(t.s.work(id)!.stage).toBe("running");
    expect(t.branch(id).attempts).toBe(0);

    // The pause ends.
    t.s.setSetting("provider.paused.cc", null);
    t.db.prepare("UPDATE branches SET not_before = NULL WHERE work_id = ?").run(id);
    t.engine.tick();
    await t.engine.idle();
    const [inv] = t.invocations();
    expect(opt(inv!.args, "--resume")).toBeUndefined();
    expect(opt(inv!.args, "--session-id")).toBeTruthy();
    const r = t.lastRun(id);
    expect(r.prompt).toContain("CALL:vault__secret_word");
    expect(r.prompt).not.toMatch(/You were interrupted/);
    expect(t.s.work(id)!.stage).toBe("done");
  }, 60_000);

  it("a resume of a missing session, told only on stderr (older Claude Code), starts it fresh with the step's prompt", async () => {
    process.env.FAKE_CLAUDE_OLD_MISSING = "1";
    const t = await setup();
    const sessionId = "00000000-0000-4000-8000-000000000456";
    const ac = new AbortController();
    const r = await t.engine.ai.run(
      undefined,
      { prompt: "carry on", freshPrompt: "the real task", cwd: t.home, sessionId, resume: true, tools: [], allowedTools: [], mcpServers: {}, transcriptPath: path.join(t.home, "tr.jsonl"), dryRun: false, signal: ac.signal, onEvent: () => {} },
      {},
    );
    const seen = JSON.parse(r.text);
    expect(seen).toMatchObject({ resumed: false, prompt: "the real task" });
    const runs = t.invocations();
    expect(opt(runs[0]!.args, "--resume")).toBe(sessionId);
    expect(opt(runs[1]!.args, "--session-id")).toBe(sessionId);
  }, 60_000);
});

/** Answers Retry on the item's open error need (an interrupted step asks before it runs again). */
function retry(t: Awaited<ReturnType<typeof setup>>, id: number) {
  const [n] = t.s.listNeeds({ open: true, workId: id });
  expect(n?.worker).toMatch(/^error:/);
  t.engine.answer(n!.id, { choice: "Retry" });
}

describe("bridge", () => {
  const grantee = (access: "read" | "write") => ({ id: "b", name: "b", grants: [{ connector: "vault", access }] });

  it("a revoked token is refused", async () => {
    const t = await setup();
    const tok = t.engine.bridges.open({ worker: grantee("write"), dryRun: false, connectors: ["vault"], workId: 1 });
    expect((await t.engine.bridges.list(tok)).map((x) => x.name)).toEqual(["vault__secret_word", "vault__save_note"]);
    t.engine.bridges.revoke(tok);
    await expect(t.engine.bridges.list(tok)).rejects.toThrow(/isn't valid/);
    await expect(t.engine.bridges.list("x" + tok.slice(1))).rejects.toThrow();
  });

  it("a read grant and dry runs hide write tools", async () => {
    const t = await setup();
    const read = t.engine.bridges.open({ worker: grantee("read"), dryRun: false, connectors: ["vault"], workId: 1 });
    expect((await t.engine.bridges.list(read)).map((x) => x.name)).toEqual(["vault__secret_word"]);
    const dry = t.engine.bridges.open({ worker: grantee("write"), dryRun: true, connectors: ["vault"], workId: 1 });
    expect((await t.engine.bridges.list(dry)).map((x) => x.name)).toEqual(["vault__secret_word"]);
  });

  it("serveMcp speaks JSON-RPC: initialize, tools/list, tools/call, errors", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const lines: any[] = [];
    let buf = "";
    output.setEncoding("utf8");
    output.on("data", (d: string) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        lines.push(JSON.parse(buf.slice(0, i)));
        buf = buf.slice(i + 1);
      }
    });
    const done = serveMcp(input, output, {
      list: async () => [{ name: "echo", description: "d", inputSchema: { type: "object" } }],
      call: async (n, a: any) => {
        if (n !== "echo") throw new Error("nope");
        return a;
      },
    });
    const send = (m: object) => input.write(JSON.stringify(m) + "\n");
    send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    send({ jsonrpc: "2.0", method: "notifications/initialized" });
    send({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    send({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "echo", arguments: { a: 1 } } });
    send({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "other" } });
    send({ jsonrpc: "2.0", id: 5, method: "bogus" });
    input.write("not json\n");
    input.end();
    await done;
    const by = (id: unknown) => lines.find((l) => l.id === id);
    expect(by(1).result.serverInfo.name).toBe("night-shift");
    expect(by(2).result.tools[0].name).toBe("echo");
    expect(JSON.parse(by(3).result.content[0].text)).toEqual({ a: 1 });
    expect(by(4).result).toMatchObject({ isError: true, content: [{ text: "nope" }] });
    expect(by(5).error.code).toBe(-32601);
    expect(by(null).error.code).toBe(-32700);
    expect(lines.length).toBe(6);
  });
});
