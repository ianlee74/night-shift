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
import claudeCode from "../src/providers/claude-code.js";
import { defineConnector, defineWorker } from "../src/sdk/index.js";
import { pipeName } from "../src/shared/home.js";

/**
 * The Claude Code provider against a fake `claude` (test/fixtures/fake-claude.mjs), with the real
 * MCP bridge (run from source through tsx) and the real pipe server.
 */

const FAKE = path.resolve("test/fixtures/fake-claude.mjs");
const BRIDGE = path.resolve("src/bridge/main.ts");
const TSX = import.meta.resolve("tsx");

let writes: unknown[] = [];
const vault = defineConnector({
  kind: "connector",
  type: "vault",
  title: "Vault",
  create: () => ({
    tools: () => [
      { name: "secret_word", access: "read", description: "Returns the secret word" },
      { name: "save_note", access: "write", description: "Saves a note", input: (z) => z.object({ text: z.string() }) },
    ],
    call: async (t, i) => (t === "secret_word" ? { word: "pineapple" } : (writes.push(i), { saved: true })),
  }),
});
let lastRun: any;
const builder = defineWorker({
  kind: "worker",
  name: "b",
  title: "b",
  role: "builder",
  build: async (w, ctx) => {
    lastRun = await ctx.ai.run({ prompt: w.description });
    return { kind: "done", result: { kind: "text", data: lastRun.text } };
  },
});
const triage = defineWorker({ kind: "worker", name: "t", title: "t", role: "triage", triage: async () => ({ kind: "close", reason: "n/a" }) });

interface Inv {
  args: string[];
  pid: number;
  apiKey: string | null;
  configDir: string | null;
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
  lastRun = undefined;
});

async function setup(opts: { grant?: "read" | "write"; providerCfg?: object; secrets?: MemorySecrets } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-prov-"));
  dirs.push(home);
  const log = path.join(home, "fake.log");
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_SESSIONS = path.join(home, "sessions");
  const db = new DatabaseSync(path.join(home, "t.db"));
  const pipe = pipeName(home, true);
  const secrets = opts.secrets ?? new MemorySecrets();
  const reg = new Registry();
  for (const m of [claudeCode, vault, builder, triage]) reg.register(m);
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
  const w = (id: string, role: string, module: string, extra: object = {}) =>
    s.putConfig("worker", { id, name: id, role, module, config: {}, grants: [], accepts: [], automation: true, enabled: true, cap: 1, priority: 0, intervalSec: 60, ...extra });
  w("b", "builder", "b", { grants: [{ connector: "vault", access: opts.grant ?? "write" }], accepts: [{ type: "x" }] });
  w("t", "triage", "t");
  s.putConfig("pipeline", { id: "p", name: "P", automation: true, intake: [], triage: "t", routes: [{ type: "x" }], retries: [60, 600], expected: {} });
  const item = (prompt: string) => {
    const id = s.createWork({ pipeline: "p", origin: { connector: "vault", ref: String(Math.random()) }, title: "t", description: prompt, triageWorker: "t" });
    s.move(id, "ready", { type: "x" });
    return id;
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
  return { home, db, s, secrets, get engine() { return engine; }, make, item, invocations, until, beating };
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

  it("runs with the worker's granted connector tools through the bridge, and records a transcript", async () => {
    const t = await setup();
    const id = t.item('CALL:vault__secret_word:{}\nCALL:vault__save_note:{"text":"pineapple"}');
    t.engine.tick();
    await t.engine.idle();
    expect(t.s.work(id)!.stage).toBe("done");
    const r = JSON.parse(lastRun.text);
    expect(r.listed).toEqual(["vault__secret_word", "vault__save_note"]);
    expect(r.results[0]).toContain("pineapple");
    expect(writes).toEqual([{ text: "pineapple" }]);
    expect(r.allowed).toContain("mcp__nightshift__vault__save_note");
    expect(r.tools).toBe("Read,Glob,Grep,Edit,Write");
    expect(t.engine.bridges.size).toBe(0);
    const tl = t.s.timeline(id).map((x: any) => x.text).join("\n");
    expect(tl).toMatch(/b used vault\/save_note/);
    const tdir = path.join(t.home, "transcripts", String(id));
    const files = fs.readdirSync(tdir);
    expect(files).toEqual([`${lastRun.sessionId}.jsonl`]);
    const txt = fs.readFileSync(path.join(tdir, files[0]!), "utf8");
    expect(txt).toContain("nightshift_exit");
    // The MCP config (which holds the run's token) is gone, and the token isn't in the transcript.
    const inv = t.invocations().at(-1)!;
    expect(fs.existsSync(opt(inv.args, "--mcp-config")!)).toBe(false);
    expect(txt).not.toMatch(/NIGHT_SHIFT_BRIDGE_TOKEN/);
  }, 60_000);

  it("a read grant offers only read tools, and a write call through the bridge is refused", async () => {
    const t = await setup({ grant: "read" });
    t.item('CALL:vault__save_note:{"text":"nope"}');
    t.engine.tick();
    await t.engine.idle();
    const r = JSON.parse(lastRun.text);
    expect(r.listed).toEqual(["vault__secret_word"]);
    expect(r.results[0]).toMatch(/No tool/);
    expect(writes).toEqual([]);
    expect(r.allowed).not.toContain("save_note");
  }, 60_000);

  it("a usage limit pauses the provider and holds the item without spending a retry", async () => {
    const reset = Math.floor(Date.now() / 1000) + 3600;
    process.env.FAKE_CLAUDE_RESET = String(reset);
    const t = await setup();
    const id = t.item("LIMIT");
    t.engine.tick();
    await t.engine.idle();
    const w = t.s.work(id)!;
    expect(w.stage).toBe("building");
    expect(w.attempts).toBe(0);
    // Looked at again within a minute, when routing can fail over; until then it waits.
    expect(w.not_before).toBeGreaterThan(Date.now());
    expect(w.not_before).toBeLessThanOrEqual(Date.now() + 60_000);
    expect(w.reason).toMatch(/usage limit/);
    expect(t.engine.ai.pausedUntil("cc")).toBe(reset * 1000);
    // Nothing else starts against that provider until the reset.
    const n = t.invocations().length;
    const id2 = t.item("CALL:vault__secret_word:{}");
    t.engine.tick();
    await t.engine.idle();
    expect(t.invocations().length).toBe(n);
    expect(t.s.work(id2)!.reason).toMatch(/usage limit/);
    expect(t.s.work(id2)!.attempts).toBe(0);
    // With no failover, routing holds it until the reset.
    expect(t.s.work(id2)!.not_before).toBe(reset * 1000);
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

  it("after a restart, the run resumes the same session", async () => {
    const t = await setup();
    const id = t.item("HANG");
    t.engine.tick();
    await t.until(() => fs.existsSync(path.join(t.home, "sessions")) && fs.readdirSync(path.join(t.home, "sessions")).length > 0);
    const first = t.invocations()[0]!;
    const session = opt(first.args, "--session-id")!;
    await t.engine.shutdown(3000);
    await t.until(() => !t.beating(), 5000);
    expect(t.s.leaseOf(id)).toBeTruthy();
    expect(t.s.work(id)!.attempts).toBe(0);

    // A config left by a run killed with the app (dead token inside) is swept on startup.
    const stale = path.join(t.home, "transcripts", String(id), "mcp-stale-1-1.json");
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, "{}");
    t.make().recover();
    expect(fs.existsSync(stale)).toBe(false);
    t.engine.tick();
    await t.engine.idle();
    const again = t.invocations().at(-1)!;
    expect(opt(again.args, "--resume")).toBe(session);
    expect(JSON.parse(lastRun.text)).toMatchObject({ resumed: true });
    expect(JSON.parse(lastRun.text).prompt).toMatch(/You were interrupted/);
    expect(lastRun.sessionId).toBe(session);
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
    t.engine.tick();
    await t.engine.idle();
    const after = t.invocations().slice(1);
    expect(opt(after[0]!.args, "--resume")).toBe(session);
    expect(opt(after[1]!.args, "--session-id")).toBe(session);
    expect(JSON.parse(lastRun.text)).toMatchObject({ resumed: false });
    expect(t.s.work(id)!.stage).toBe("done");
  }, 60_000);
});

describe("bridge", () => {
  it("a revoked token is refused", async () => {
    const t = await setup();
    const w = t.s.getConfig("worker", "b")!;
    const tok = t.engine.bridges.open({ worker: w, dryRun: false, connectors: ["vault"], workId: 1 });
    expect((await t.engine.bridges.list(tok)).map((x) => x.name)).toEqual(["vault__secret_word", "vault__save_note"]);
    t.engine.bridges.revoke(tok);
    await expect(t.engine.bridges.list(tok)).rejects.toThrow(/isn't valid/);
    await expect(t.engine.bridges.list("x" + tok.slice(1))).rejects.toThrow();
  });

  it("dry runs hide write tools", async () => {
    const t = await setup();
    const tok = t.engine.bridges.open({ worker: t.s.getConfig("worker", "b")!, dryRun: true, connectors: ["vault"], workId: 1 });
    expect((await t.engine.bridges.list(tok)).map((x) => x.name)).toEqual(["vault__secret_word"]);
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
