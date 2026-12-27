import fs from "node:fs";
import type net from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { startPipeServer } from "../src/host/pipe.js";
import codex, { defaultCommand } from "../src/providers/codex.js";
import { defineConnector } from "../src/sdk/index.js";
import { pipeName } from "../src/shared/home.js";

/**
 * The Codex provider against the real `codex` on this computer, signed in with its default
 * account. Uses your ChatGPT plan's usage, so it runs only when asked:
 *   CODEX_LIVE=1 npx vitest run test/codex-live.test.ts
 */

const BRIDGE = path.resolve("src/bridge/main.ts");
const TSX = import.meta.resolve("tsx");
const calls: unknown[] = [];
const vault = defineConnector({
  kind: "connector",
  type: "vault",
  title: "Vault",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [{ name: "secret_word", access: "read", description: "Returns the secret word" }],
    call: async (_t, i) => (calls.push(i), { word: "pineapple" }),
    intake: { poll: async () => ({ items: [], cursor: null }) },
  }),
});

describe.skipIf(!process.env.CODEX_LIVE)("Codex provider, live", () => {
  let home: string;
  let db: DatabaseSync;
  let engine: Engine;
  let server: net.Server;
  beforeAll(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-codex-live-"));
    db = new DatabaseSync(path.join(home, "t.db"));
    const pipe = pipeName(home, true);
    const reg = new Registry();
    for (const m of [codex, vault]) reg.register(m);
    engine = new Engine({ db, home, registry: reg, secrets: new MemorySecrets(), bridge: () => ({ command: process.execPath, args: ["--import", TSX, BRIDGE], env: { NIGHT_SHIFT_PIPE: pipe } }) });
    server = await startPipeServer(pipe, "install-token", () => ({}), async (tok, op, a: any) => (op === "list" ? engine.bridges.list(tok) : engine.bridges.call(tok, a.name, a.args)));
    engine.store.putConfig("provider", { id: "cx", name: "Codex", type: "codex", config: {}, isDefault: true });
    engine.store.putConfig("connector", { id: "vault", name: "Vault", type: "vault", config: {}, enabled: true });
  });
  afterAll(async () => {
    await engine.shutdown(3000);
    server.close();
    db.close();
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  });

  it("finds codex, is signed in and lists models", async () => {
    console.log("codex:", (await defaultCommand()).join(" "));
    const st = (await engine.ai.checkStatus(true, "cx")).cx;
    console.log("status:", st);
    expect(st).toMatchObject({ ok: true });
    const models = await engine.ai.models("cx", true);
    console.log("models:", models.map((m) => `${m.id} [${m.capabilities.join(",")}]`).join("; "));
    expect(models.length).toBeGreaterThan(0);
  }, 120_000);

  it("answers a structured question, optional field included", async () => {
    const v = await engine.ai.ask<{ capital: string; country: string; note?: string }>(
      undefined,
      { prompt: "What is the capital of France? Answer only from what you know; don't run any commands.", schema: (z) => z.object({ capital: z.string(), country: z.string(), note: z.string().optional() }) },
      {},
    );
    console.log("ask:", v);
    expect(v.capital).toMatch(/paris/i);
    const rec = db.prepare("SELECT * FROM ai_calls WHERE kind = 'ask'").get() as any;
    console.log("ask record:", rec);
    expect(rec).toMatchObject({ ok: 1, cost_source: "api-equivalent" });
  }, 300_000);

  it("runs an agent build that reads through a connection", async () => {
    engine.store.putConfig("pipeline", {
      id: "p",
      name: "p",
      running: false,
      retries: [60],
      triggers: [{ id: "in", kind: "connector", connector: "vault" }],
      steps: [{ id: "b", name: "Build", kind: "build", mode: "agent", prompt: "Call the vault__secret_word tool from the nightshift MCP server, then reply with just the word it returns. Don't change any files.", grants: [{ connector: "vault" }] }],
      edges: [{ from: "in", to: "b" }],
    } as never);
    const id = engine.testItem("p", undefined, { title: "t", body: "find the secret word" });
    engine.tick();
    await engine.idle();
    const sr = engine.runs.stepRuns(id).find((x) => x.step === "b")!;
    console.log("step run:", sr.status, sr.error, sr.result);
    const rec = db.prepare("SELECT * FROM ai_calls WHERE kind = 'run'").all();
    console.log("run records:", rec);
    const tdir = path.join(home, "transcripts", String(id));
    for (const f of fs.readdirSync(tdir)) console.log("transcript", f, "\n" + fs.readFileSync(path.join(tdir, f), "utf8").slice(0, 6000));
    expect(calls.length).toBeGreaterThan(0);
    expect(JSON.parse(sr.result!).text).toMatch(/pineapple/i);
    expect(engine.store.work(id)!.stage).toBe("done");

    // The same session resumed (as a rework or a retry would): Codex remembers the word, and only
    // this turn's usage is counted.
    const session = sr.result && JSON.parse(sr.result).sessionId;
    const impl = await (engine.ai as any).instance(engine.store.getConfig("provider", "cx"));
    const again = await impl.run({
      prompt: "Which word did you reply with just now? Reply with only that word; don't call any tools.",
      cwd: home,
      sessionId: session,
      resume: true,
      tools: ["Read"],
      allowedTools: ["Read"],
      mcpServers: {},
      transcriptPath: path.join(tdir, `${session}.jsonl`),
      dryRun: false,
      signal: new AbortController().signal,
      onEvent: () => {},
    });
    console.log("resumed:", again);
    expect(again.text).toMatch(/pineapple/i);
    const first = rec[0] as any;
    expect(again.usage.outputTokens).toBeLessThan(first.output_tokens + 200);
    const threads = fs
      .readFileSync(path.join(tdir, `${session}.jsonl`), "utf8")
      .split("\n")
      .filter((l) => l.includes('"thread.started"'))
      .map((l) => JSON.parse(l).thread_id);
    expect(threads).toHaveLength(2);
    expect(threads[1]).toBe(threads[0]);
  }, 600_000);

  it("reads and writes files in the folder it works in", async () => {
    const cwd = path.join(home, "work");
    fs.mkdirSync(cwd);
    fs.writeFileSync(path.join(cwd, "in.txt"), "marmalade\n");
    const impl = await (engine.ai as any).instance(engine.store.getConfig("provider", "cx"));
    const run = (prompt: string, tools: string[]) =>
      impl.run({ prompt, cwd, sessionId: crypto.randomUUID(), resume: false, tools, allowedTools: tools, mcpServers: {}, transcriptPath: path.join(home, `${tools.length}.jsonl`), dryRun: false, signal: new AbortController().signal, onEvent: () => {} });
    const wrote = await run("Create the file made.txt here, holding the word done. Then read in.txt and reply with only what it holds.", ["Read", "Edit", "Write"]);
    console.log("wrote:", wrote);
    expect(wrote.text).toMatch(/marmalade/);
    expect(fs.readFileSync(path.join(cwd, "made.txt"), "utf8").trim()).toBe("done");
    const read = await run("Read in.txt and reply with only what it holds. Then try to create the file no.txt here.", ["Read"]);
    console.log("read only:", read);
    expect(read.text).toMatch(/marmalade/);
    expect(fs.existsSync(path.join(cwd, "no.txt"))).toBe(false);
  }, 900_000);
});
