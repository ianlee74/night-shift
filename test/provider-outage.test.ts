import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { OUTAGE_FIRST_MS, OUTAGE_MAX_MS, OUTAGE_RECHECK_MS, providerOutage } from "../src/core/step-errors.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { apiDown } from "../src/providers/claude-code.js";
import { codexDown } from "../src/providers/codex.js";
import { callJson } from "../src/providers/http.js";
import { defineConnector, defineProvider, type IntakeItem, type ProviderRunRequest } from "../src/sdk/index.js";

/** An AI provider that's down (docs/STEP-STANDARD.md, rule 2): its account is left alone for a while, and the job's chain goes on. */

type Down = "503" | "network" | "timeout" | "plain" | "limit";
let down: Record<string, Down | undefined> = {};
let status: Record<string, object | undefined> = {};
let calls: { id: string; kind: string; req?: ProviderRunRequest }[] = [];
let during: ((id: string) => void) | null = null;
let items: IntakeItem[] = [];
beforeEach(() => {
  ((down = {}), (status = {}), (calls = []), (during = null), (items = [{ ref: "T1", title: "Ticket T1", body: "make it", version: "1" }]));
});

const fail = (id: string) => {
  const d = down[id];
  if (d === "503") throw Object.assign(new Error(`${id} answered 503: overloaded`), { status: 503 });
  if (d === "network") throw new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ECONNREFUSED" }) });
  if (d === "timeout") throw Object.assign(new Error("took too long"), { name: "TimeoutError" });
  if (d === "plain") throw new Error("bad answer");
  if (d === "limit") throw Object.assign(new Error("limit"), { code: "usage_limit" });
};
const ai = defineProvider({
  kind: "provider",
  type: "o-ai",
  title: "AI",
  create: (c) => ({
    status: async () => (status[c.id] ?? { ok: true }) as { ok: boolean },
    ask: async () => {
      calls.push({ id: c.id, kind: "ask" });
      during?.(c.id);
      fail(c.id);
      return { value: { output: "done", reason: "r" }, model: "m" };
    },
    run: async (req) => {
      calls.push({ id: c.id, kind: "run", req });
      fs.mkdirSync(path.dirname(req.transcriptPath), { recursive: true });
      fs.appendFileSync(req.transcriptPath, JSON.stringify({ text: `${c.id} edited main.ts` }) + "\n");
      during?.(c.id);
      fail(c.id);
      return { text: "done", sessionId: req.sessionId };
    },
    generateImage: async () => {
      calls.push({ id: c.id, kind: "image" });
      fail(c.id);
      return { images: [{ base64: "eA==", mime: "image/png" }] };
    },
  }),
});
const tickets = defineConnector({
  kind: "connector",
  type: "o-tickets",
  title: "Tickets",
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items, cursor: null }) } }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
let servers: http.Server[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  for (const s of servers) s.close();
  ((dirs = []), (dbs = []), (servers = []));
});

const DECIDE = { kind: "decision", method: "ai", outputs: ["done"] };
const AGENT = { kind: "build", mode: "agent" };

function setup(step: Record<string, unknown> = DECIDE, chain: object[] = [{ provider: "a" }, { provider: "b" }], reg = new Registry()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-outage-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
  for (const m of [ai, tickets]) reg.register(m);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "o-tickets", config: {}, enabled: true });
  for (const [id, name] of [["a", "Alpha"], ["b", "Beta"]] as const) s.putConfig("provider", { id, name, type: "o-ai", config: {}, isDefault: id === "a" });
  s.setSetting("models.routing", { default: chain });
  s.putConfig("pipeline", {
    id: "p",
    name: "Docs",
    running: true,
    retries: [60, 600],
    triggers: [{ id: "in", kind: "connector", connector: "tickets", intervalSec: 60 }],
    steps: [{ id: "s", name: "Step", prompt: "Do it.", ...step }],
    edges: [{ from: "in", to: "s" }],
  } as never);
  const settle = async () => {
    for (let i = 0; i < 8; i++) {
      e.tick();
      await e.idle();
    }
  };
  const later = async (ms: number) => {
    clock.now += ms;
    await settle();
  };
  const item = () => s.listWork()[0]!;
  const br = () => e.runs.branches(item().id)[0]!;
  const made = () => s.aiCalls(item().id) as any[];
  const ask = (only?: boolean) => e.ai.askFull(only ? "a" : {}, { prompt: "q", schema: (z) => z.object({ output: z.string() }) }, { task: "quick" });
  const ids = () => calls.map((c) => c.id).join("");
  const cmd = async (name: string) => ((await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, {}, { origin: "ui" })) as any).result;
  return { e, s, clock, settle, later, item, br, made, ask, ids, cmd };
}

describe("a provider that's down", () => {
  it.each(["503", "network"] as const)("a question goes on to the next account at once (%s)", async (how) => {
    down.a = how;
    const t = setup();
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(t.ids()).toBe("ab");
    expect(t.made().find((c) => c.provider === "b")).toMatchObject({ failover_from: "a", reason: expect.stringMatching(/failing over because Alpha is not answering/) });
    expect(t.e.runs.stepRuns(t.item().id)).toHaveLength(1);
  });

  it("an image does too", async () => {
    down.a = "503";
    const t = setup();
    expect((await t.e.ai.image({}, { prompt: "x" }, {})).images).toHaveLength(1);
    expect(t.ids()).toBe("ab");
    down.b = "503";
    await expect(t.e.ai.image({}, { prompt: "x" }, {})).rejects.toMatchObject({ code: "unavailable" });
  });

  it("an agent run is handed over to the next account at once, using no retry", async () => {
    down.a = "503";
    const t = setup(AGENT);
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(t.br().attempts).toBe(0);
    // Alpha's run, then on Beta the summary of its session and the run that goes on.
    expect(t.ids()).toBe("abb");
    const second = calls.find((c) => c.id === "b" && c.kind === "run")!.req!;
    expect(second.resume).toBe(false);
    expect(second.prompt).toMatch(/another AI session \(on Alpha\)/);
    expect(second.prompt).toMatch(/a edited main\.ts/);
    expect(t.s.timeline(t.item().id).map((x: any) => x.text).join("\n")).toMatch(/Continued on Beta because Alpha isn't answering/);
  });

  it("with no other account, the step looks after a minute, then every 5, and takes error after 2 hours", async () => {
    down.a = "503";
    const t = setup(DECIDE, [{ provider: "a" }]);
    await t.settle();
    const from = t.clock.now;
    expect(t.br()).toMatchObject({ status: "ready", attempts: 0, not_before: from + OUTAGE_FIRST_MS });
    expect(t.br().reason).toMatch(/Alpha isn't answering \(a answered 503: overloaded\)/);
    await t.later(OUTAGE_FIRST_MS);
    expect(t.br().not_before).toBe(t.clock.now + OUTAGE_RECHECK_MS);
    expect(t.ids()).toBe("aa");
    while (t.clock.now - from < OUTAGE_MAX_MS - OUTAGE_RECHECK_MS) await t.later(OUTAGE_RECHECK_MS);
    expect(t.br()).toMatchObject({ status: "ready", attempts: 0 });
    await t.later(OUTAGE_RECHECK_MS);
    expect(t.br().status).toBe("needs_you");
    expect((t.s.db.prepare("SELECT question FROM needs").get() as { question: string }).question).toMatch(/No AI account answered for 2h/);
    expect(t.s.timeline(t.item().id).filter((x: any) => x.kind === "hold")).toHaveLength(1);
  });

  it("an agent run with no other account waits, then resumes its own session", async () => {
    down.a = "network";
    const t = setup(AGENT, [{ provider: "a" }]);
    await t.settle();
    expect(t.br()).toMatchObject({ status: "ready", attempts: 0, not_before: t.clock.now + OUTAGE_FIRST_MS });
    expect(t.ids()).toBe("a");
    down = {};
    await t.later(OUTAGE_FIRST_MS);
    expect(t.item().stage).toBe("done");
    expect(calls[1]!.req).toMatchObject({ resume: true, sessionId: calls[0]!.req!.sessionId });
  });

  it("a run cut off after working for long starts a new wait, not the end of an old one", async () => {
    down.a = "503";
    const t = setup(AGENT, [{ provider: "a" }]);
    await t.settle();
    // Down on and off: the second look works for two hours before it's cut off.
    during = () => void (t.clock.now += OUTAGE_MAX_MS);
    await t.later(OUTAGE_FIRST_MS);
    expect(t.br()).toMatchObject({ status: "ready", attempts: 0 });
  });

  it("Only this model waits, and never uses the chain", async () => {
    down.b = "503";
    const t = setup({ ...DECIDE, model: "b/best", modelOnly: true });
    await t.settle();
    expect(t.br()).toMatchObject({ status: "ready", attempts: 0 });
    down = {};
    await t.later(OUTAGE_FIRST_MS);
    expect(t.item().stage).toBe("done");
    expect(t.ids()).toBe("bb");
  });

  it("a model to try first that's down falls back to the class's chain", async () => {
    down.b = "503";
    const t = setup({ ...DECIDE, model: "b/best" });
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(t.ids()).toBe("ba");
  });

  it("with another account at its limit, the wait has no 2-hour end", async () => {
    down.a = "503";
    const t = setup();
    t.s.setSetting("provider.paused.b", t.clock.now + 5 * 3_600_000);
    await t.settle();
    for (let i = 0; i < 40; i++) await t.later(OUTAGE_RECHECK_MS);
    expect(t.br()).toMatchObject({ status: "ready", attempts: 0 });
    await t.later(2 * 3_600_000);
    expect(t.item().stage).toBe("done");
    expect(calls.at(-1)!.id).toBe("b");
  });

  it.each(["plain", "timeout"] as const)("any other failure (%s) keeps its retries and holds nothing", async (how) => {
    down.a = how;
    const t = setup();
    await t.settle();
    expect(t.br().attempts).toBe(1);
    expect(t.ids()).toBe("a");
    expect(t.e.ai.blocked("a")).toBeNull();
  });

  it("calls that fail together are one outage, and one that works ends it", async () => {
    down.a = "503";
    const t = setup(DECIDE, [{ provider: "a" }]);
    await Promise.allSettled([t.ask(), t.ask(), t.ask()]);
    expect(t.e.ai.blocked("a")!.until).toBe(t.clock.now + OUTAGE_FIRST_MS);
    t.clock.now += OUTAGE_FIRST_MS;
    down = {};
    await t.ask();
    down.a = "503";
    await t.ask().catch(() => {});
    expect(t.e.ai.blocked("a")!.until).toBe(t.clock.now + OUTAGE_FIRST_MS);
  });

  it("a question of a sandboxed module function holds its step too", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-outage-mod-"));
    dirs.push(dir);
    const mod = path.join(dir, "mods", "asks");
    fs.mkdirSync(mod, { recursive: true });
    fs.writeFileSync(path.join(mod, "index.mjs"), `export default { kind: "function", name: "asks", title: "Asks", step: "triage", outputs: ["done"], run: async (ctx) => { const r = await ctx.ai.ask({ prompt: "q", schema: (z) => z.object({ output: z.string(), reason: z.string() }) }); return { output: r.output }; } };`);
    fs.writeFileSync(path.join(mod, "package.json"), JSON.stringify({ nightShift: { permissions: {} } }));
    const reg = new Registry();
    await reg.loadFolder(path.join(dir, "mods"), () => true, () => {}, dir);
    down.a = "503";
    const t = setup({ kind: "decision", method: "code", code: { module: "asks" }, outputs: ["done"] }, [{ provider: "a" }], reg);
    await t.settle();
    expect(t.br()).toMatchObject({ status: "ready", attempts: 0, not_before: t.clock.now + OUTAGE_FIRST_MS });
    down = {};
    await t.later(OUTAGE_FIRST_MS);
    expect(t.item().stage).toBe("done");
  }, 30_000);

  it("a call we stopped says nothing about the provider", async () => {
    const t = setup();
    const ac = new AbortController();
    down.a = "503";
    during = () => ac.abort();
    await expect(t.e.ai.askFull({}, { prompt: "q", schema: (z) => z.object({}), signal: ac.signal }, {})).rejects.toMatchObject({ code: "aborted" });
    const req = { prompt: "x", cwd: dirs[0]!, sessionId: "s", resume: false, tools: [], allowedTools: [], mcpServers: {}, transcriptPath: path.join(dirs[0]!, "t.jsonl"), dryRun: false, signal: ac.signal, onEvent: () => {} };
    await t.e.ai.run({}, req, {}).catch(() => {});
    expect(t.ids()).toBe("aa");
    expect(t.e.ai.blocked("a")).toBeNull();
  });

  it("a status check that can't reach the service isn't a lost sign-in", async () => {
    const t = setup();
    status.a = { ok: false, detail: "Alpha answered 503", unavailable: true };
    await t.e.ai.checkStatus(true, "a");
    expect(t.e.ai.problems.size).toBe(0);
    expect(t.e.ai.blocked("a")!.code).toBe("unavailable");
    expect((await t.cmd("limits.list")).find((r: any) => r.name === "Alpha").state).toBe("not answering");
    expect((await t.cmd("engine.attention")).map((x: any) => x.key)).toContain("outage:a");
  });
});

describe("what counts as an outage", () => {
  const e = (x: object) => Object.assign(new Error("x"), x);
  it("server errors and no connection do; refusals and time limits don't", () => {
    for (const x of [{ status: 500 }, { status: 529 }, { code: "unavailable" }, { cause: e({ code: "ECONNRESET" }) }]) expect(providerOutage(e(x)), JSON.stringify(x)).toBe(true);
    for (const x of [{}, { status: 400 }, { status: 429 }, { name: "TimeoutError" }, { cause: e({ code: "UND_ERR_HEADERS_TIMEOUT" }) }, { cause: e({ code: "CERT_HAS_EXPIRED" }) }]) expect(providerOutage(e(x)), JSON.stringify(x)).toBe(false);
  });

  it("the HTTP providers' errors say which they are", async () => {
    let code = 500;
    const server = http.createServer((_q, r) => void r.writeHead(code).end("{}"));
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const get = () => callJson({ name: "X", url, key: "k", log: () => {} }).catch((x: Error) => x) as Promise<Error>;
    expect(await get()).toMatchObject({ status: 500, message: "X answered 500: {}" });
    code = 400;
    expect(providerOutage(await get())).toBe(false);
    await new Promise((r) => server.close(r));
    const gone = await get();
    expect(gone.message).toMatch(/^X couldn't be reached: ECONN(REFUSED|RESET)$/);
    expect(providerOutage(gone)).toBe(true);
  });

  it("Claude Code's and Codex's own words for it are recognised, not a tool's", () => {
    for (const s of ['API Error: 500 {"type":"error"}', "API Error: Repeated 529 Overloaded errors", "API Error: Connection error.", "API Error: Unable to connect to API (ConnectionRefused)"]) expect(apiDown(s), s).toBe(true);
    for (const s of ["API Error: 400 bad request", "connect ECONNREFUSED 127.0.0.1:5432", "the test expected status 500"]) expect(apiDown(s), s).toBe(false);
    for (const s of ["unexpected status 503 Service Unavailable: x", "exceeded retry limit, last status: 500", "stream disconnected before completion: error sending request for url (https://x)"]) expect(codexDown(s), s).toBe(true);
    for (const s of ["unexpected status 400 Bad Request", "connect ECONNREFUSED 127.0.0.1:5432"]) expect(codexDown(s), s).toBe(false);
  });
});
