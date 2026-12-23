import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import github from "../src/connectors/github.js";
import { McpClient } from "../src/connectors/mcp-client.js";
import mcp, { statusIn } from "../src/connectors/mcp.js";
import { callSignal, shared, withSignal } from "../src/core/call-signal.js";
import { Engine } from "../src/core/engine.js";
import { Gateway, MemorySecrets } from "../src/core/gateway.js";
import { prepareGitWorkspace, pushBranch, type PushTry } from "../src/core/git-workspace.js";
import { Registry } from "../src/core/modules.js";
import { SharedCalls } from "../src/core/shared-calls.js";
import { marksOf, outageOf } from "../src/core/step-errors.js";
import { createGitHub, setGitHubFactoryForTests } from "../src/github/client.js";
import { defineConnector, defineFunction } from "../src/sdk/index.js";
import { FakeGitHub } from "./github/fakes.js";

/** Rules 2, 3, 6, 8 and 11 of docs/STEP-STANDARD.md where nobody saw how a call ended. */

vi.setConfig({ testTimeout: 60_000 });

const R = "o/app";
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
let done: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  setGitHubFactoryForTests(null);
  for (const f of done) await f();
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true, maxRetries: 3 });
  dirs = [];
  dbs = [];
  done = [];
});
const temp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "ns-lost-"));
  dirs.push(d);
  return d;
};
const err = (x: object, m = "x") => Object.assign(new Error(m), x);

let does: Record<string, (input: any, ctx: any) => unknown> = {};
let calls: string[] = [];
const svc = defineConnector({
  kind: "connector",
  type: "svc",
  title: "Service",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [
      { name: "write", access: "write", description: "Writes", input: (z) => z.object({ id: z.string(), text: z.string().optional() }) },
      { name: "look", access: "read", description: "Reads", input: (z) => z.object({ id: z.string() }) },
    ],
    call: async (tool, input, ctx) => {
      const id = (input as { id: string }).id;
      calls.push(id + ((input as { text?: string }).text !== undefined ? `:${(input as { text?: string }).text}` : ""));
      return (await does[id]?.(input, ctx)) ?? { ok: true };
    },
    intake: { poll: async () => ({ items: [{ ref: "1", title: "One", body: "", version: "1" }], cursor: null }) },
  }),
});
const fetches = defineFunction({ kind: "function", name: "fetches", title: "F", step: "action", outputs: ["done"], run: async () => (await does.fetches?.(null, null)) as never });

function engine(reg: Registry, dir = temp()) {
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  const make = () => new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  return { e: make(), clock, make };
}
const settle = async (t: { e: Engine; clock: { now: number } }, ms = 0, rounds = 6) => {
  for (let i = 0; i < rounds; i++) {
    t.clock.now += ms;
    t.e.tick();
    await t.e.idle();
  }
};
const spin = async (t: { e: Engine }) => {
  for (let i = 0; i < 6; i++) {
    t.e.tick();
    await new Promise((r) => setTimeout(r, 5));
  }
};
const item = (t: { e: Engine }) => t.e.store.listWork({ limit: 5 })[0]!;
const text = (t: { e: Engine }) => t.e.store.timeline(item(t).id).map((x) => x.text).join("\n");

function flow(steps: unknown[], edges: unknown[], o: { retries?: number[]; also?: ReturnType<typeof defineFunction> } = {}) {
  calls = [];
  does = {};
  const reg = new Registry();
  reg.register(svc);
  reg.register(fetches);
  if (o.also) reg.register(o.also);
  const t = engine(reg);
  t.e.store.putConfig("connector", { id: "svc", name: "Service", type: "svc", config: {}, enabled: true });
  t.e.store.putConfig("pipeline", { id: "p", name: "P", running: true, retries: o.retries ?? [], triggers: [{ id: "in", kind: "connector", connector: "svc", intervalSec: 60 }], steps, edges } as never);
  return t;
}
const act = (id: string, x: object = {}) => ({ id, name: id.toUpperCase(), kind: "action", connector: "svc", tool: "write", input: { id }, ...x });

describe("two branches that fail at once", () => {
  const steps = [act("a"), act("b"), act("ha", { input: { id: "ha", text: "{{error_step}} {{error}}" } }), act("hb", { input: { id: "hb", text: "{{error_step}} {{error}}" } }), act("after", { input: { id: "after", text: "{{error_step}}" } })];
  const edges = [
    { from: "in", to: "a" },
    { from: "in", to: "b" },
    { from: "a", output: "error", to: "ha" },
    { from: "b", output: "error", to: "hb" },
    { from: "ha", output: "done", to: "after" },
  ];
  it("each hand their own error on, all the way down, and after a restart", async () => {
    const t = flow(steps, edges);
    let failA!: (e: Error) => void;
    let failB!: (e: Error) => void;
    does = { a: () => new Promise((_, r) => (failA = r)), b: () => new Promise((_, r) => (failB = r)) };
    await spin(t);
    failA(new Error("one"));
    failB(new Error("two"));
    await t.e.idle();
    expect(calls).toEqual(["a", "b"]);
    const t2 = { ...t, e: t.make() };
    t2.e.recover();
    await settle(t2);
    expect(calls.slice(2).sort()).toEqual(["after:A", "ha:A one", "hb:B two"]);
  });
});

async function onGitHub(steps: unknown[], o: { before?(f: FakeGitHub): void; retries?: number[] } = {}) {
  const f = new FakeGitHub("owner");
  const reg = new Registry();
  reg.register(github);
  const t = engine(reg);
  f.clock = () => new Date(t.clock.now);
  f.addIssue(R, 1, { labels: ["go"], author: "owner", association: "OWNER", title: "Old" });
  o.before?.(f);
  const g = f.asGitHub() as any;
  setGitHubFactoryForTests(() => g);
  t.e.store.putConfig("connector", { id: "gh", name: "GitHub", type: "github", config: { token: "gh" }, enabled: true });
  t.e.store.putConfig("project", { id: "proj", name: "Proj", workspace: { repos: [{ connector: "gh", repo: R, access: "pr", default: true }], connectors: ["gh"] } } as never);
  t.e.store.putConfig("pipeline", {
    id: "p",
    project: "proj",
    name: "P",
    running: true,
    retries: o.retries ?? [],
    triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: `repo:${R} label:go` }, intervalSec: 60 }],
    steps: [...steps, { id: "hold", name: "Hold", kind: "ask", question: "ok?", outputs: ["yes"] }],
    edges: [{ from: "in", to: (steps[0] as { id: string }).id }, { from: (steps[0] as { id: string }).id, output: "done", to: "hold" }],
  } as never);
  /** The next call does its work, and its answer never comes. */
  const lose = (name: string) => {
    const real = g[name].bind(g);
    g[name] = async (...a: unknown[]) => {
      g[name] = real;
      await real(...a);
      throw err({ status: 504 }, "GitHub didn't answer");
    };
  };
  return { ...t, f, g, lose };
}
const gh = (tool: string, input: object) => ({ id: "do", name: "Do", kind: "action", connector: "gh", tool, input });
const PR = gh("create_pr", { repo: R, head: "x", base: "main", title: "T", body: "" });
const cancel = async (t: { e: Engine }) => {
  t.e.cancel(item(t).id);
  await t.e.idle();
};

describe("cancelling after a write whose answer was lost", () => {
  it("closes the pull request it had opened", async () => {
    const t = await onGitHub([PR]);
    // The fake stamps pull requests with its own default time.
    t.f.prDefaults = { createdAt: new Date(t.clock.now + 60_000).toISOString() } as never;
    t.lose("createPR");
    await settle(t, 61_000, 8);
    expect(item(t).stage).toBe("needs_you");
    expect(t.f.prs, text(t)).toHaveLength(1);
    expect(t.e.undoPlan(item(t).id).undo).toEqual([expect.objectContaining({ summary: expect.stringContaining("Close pull request") })]);
    await cancel(t);
    expect(t.f.prs[0]!.state).toBe("CLOSED");
  });

  it("leaves a pull request that was there before it tried", async () => {
    const t = await onGitHub([PR], { before: (f) => void f.addPR({ repo: R, number: 9, title: "Theirs", headRefName: "x", createdAt: new Date(2026, 4, 1).toISOString() } as never) });
    const real = t.g.findPR.bind(t.g);
    let n = 0;
    t.g.findPR = async (...a: unknown[]) => (n++ ? real(...a) : Promise.reject(err({ status: 504 })));
    await settle(t, 61_000, 8);
    expect(n).toBeGreaterThan(1);
    expect(item(t).stage).toBe("needs_you");
    expect(t.e.undoPlan(item(t).id).undo).toEqual([]);
    await cancel(t);
    expect(t.f.prs[0]!.state).toBe("OPEN");
  });

  it("leaves a pull request someone else opened well after a try with no answer", async () => {
    const t = await onGitHub([PR]);
    const real = t.g.createPR;
    t.g.createPR = async () => {
      t.g.createPR = real;
      t.f.addPR({ repo: R, number: 9, title: "Theirs", headRefName: "x", createdAt: new Date(t.clock.now + 20 * 60_000).toISOString() } as never);
      throw err({ status: 504 }, "no answer");
    };
    await settle(t, 61_000, 8);
    expect(text(t)).toMatch(/no answer[\s\S]*Do → done/);
    expect(t.e.undoPlan(item(t).id).undo).toEqual([]);
  });

  it("leaves a pull request opened by hand after a plain failure", async () => {
    const t = await onGitHub([PR], { retries: [60] });
    const real = t.g.createPR;
    t.g.createPR = async () => {
      t.g.createPR = real;
      t.f.addPR({ repo: R, number: 9, title: "By hand", headRefName: "x", createdAt: new Date(t.clock.now + 1000).toISOString() } as never);
      throw err({ status: 422 }, "no commits");
    };
    await settle(t, 61_000, 8);
    expect(text(t)).toMatch(/no commits[\s\S]*Do → done/);
    expect(item(t).stage).toBe("needs_you");
    expect(t.e.undoPlan(item(t).id).undo).toEqual([]);
  });

  it.each([
    ["assign", { ref: "{{ref}}", logins: ["@me"] }, "addAssignees", (f: FakeGitHub) => f.issues.get(`${R}#1`)!.assignees, ["owner"], []],
    ["update_issue", { ref: "{{ref}}", title: "New" }, "updateIssue", (f: FakeGitHub) => f.issues.get(`${R}#1`)!.title, "New", "Old"],
  ] as const)("%s: puts back what was there", async (tool, input, call, now, during, after) => {
    const t = await onGitHub([gh(tool, input)]);
    t.lose(call);
    await settle(t, 61_000, 8);
    expect(now(t.f)).toEqual(during);
    await cancel(t);
    expect(now(t.f)).toEqual(after);
  });

  it("puts back a write Night Shift stopped in the middle of", async () => {
    const t = await onGitHub([gh("update_issue", { ref: "{{ref}}", title: "New" })]);
    const real = t.g.updateIssue.bind(t.g);
    t.g.updateIssue = async (...a: unknown[]) => {
      await real(...a);
      return new Promise(() => {});
    };
    for (let i = 0; i < 4; i++) {
      t.clock.now += 61_000;
      await spin(t);
    }
    expect(t.f.issues.get(`${R}#1`)!.title).toBe("New");
    t.g.updateIssue = real;
    const t2 = { ...t, e: t.make() };
    t2.e.recover();
    expect(t2.e.undoPlan(item(t2).id).undo).toHaveLength(1);
    await cancel(t2);
    expect(t.f.issues.get(`${R}#1`)!.title).toBe("Old");
  });

  it("records no undo for a write that was refused", async () => {
    const t = await onGitHub([gh("update_issue", { ref: "{{ref}}", title: "New" })]);
    t.g.updateIssue = async () => Promise.reject(err({ status: 422 }, "refused"));
    await settle(t, 61_000, 4);
    expect(item(t).stage).toBe("needs_you");
    expect(t.e.undoPlan(item(t).id).undo).toEqual([]);
  });
});

describe("a question on its source whose post got no answer", () => {
  it("is found there and not posted again", async () => {
    const t = await onGitHub([{ id: "do", name: "Do", kind: "ask", question: "A or B?", outputs: ["A", "B"], onSource: true }]);
    t.lose("postComment");
    await settle(t, 61_000, 3);
    const posts = () => t.f.bodies(R, 1).filter((b: string) => b.includes("A or B?"));
    expect(posts()).toHaveLength(1);
    expect(t.e.askDetails(t.e.store.listNeeds({ open: true, workId: item(t).id })[0]!.id)!.source!.error).toMatch(/didn't answer/);
    await settle(t, 6 * 60_000, 2);
    expect(posts()).toHaveLength(1);
    expect(t.e.askDetails(t.e.store.listNeeds({ open: true, workId: item(t).id })[0]!.id)!.source!.error).toBeNull();
    // The answer given here is posted once too.
    t.lose("postComment");
    t.e.answer(t.e.store.listNeeds({ open: true, workId: item(t).id })[0]!.id, { choice: "A" });
    await settle(t, 6 * 60_000, 3);
    expect(t.f.bodies(R, 1).filter((b: string) => b.includes("Answered in Night Shift"))).toHaveLength(1);
  });
});

describe("git at the remote", () => {
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8" }).trim();
  const repo = async () => {
    const root = temp();
    const origin = path.join(root, "app.git");
    fs.mkdirSync(origin);
    git(origin, "init", "--bare", "--quiet", "--initial-branch=main");
    const clone = path.join(root, "app");
    execFileSync("git", ["clone", "--quiet", origin, clone], { stdio: "ignore" });
    for (const [k, v] of [["user.name", "T"], ["user.email", "t@example.test"], ["commit.gpgsign", "false"]]) git(clone, "config", k!, v!);
    git(clone, "checkout", "--quiet", "-B", "main");
    git(clone, "commit", "--quiet", "--allow-empty", "-m", "seed");
    git(clone, "push", "--quiet", "origin", "main");
    const ws = await prepareGitWorkspace({ info: { repo: R, short: "app", default: true, path: clone, defaultBranch: "main" }, root: path.join(root, "ws"), branch: "ns/1", existing: false });
    git(ws.dir, "commit", "--quiet", "--allow-empty", "-m", "work");
    return { ws, clone, origin };
  };

  it("an outage is waited for; a repo that isn't there isn't", async () => {
    const { ws, clone, origin } = await repo();
    git(clone, "remote", "set-url", "origin", "http://127.0.0.1:1/x.git");
    expect(marksOf(await pushBranch(ws).catch((e) => e))).toEqual({ unavailable: true });
    git(clone, "remote", "set-url", "origin", `${origin}-gone`);
    const e = await pushBranch(ws).catch((x) => x);
    expect(e).toBeInstanceOf(Error);
    expect(marksOf(e)).toEqual({});
  });

  it("knows a push that landed without an answer as its own, and nobody else's", async () => {
    const { ws, clone } = await repo();
    let tried: PushTry | undefined;
    expect((await pushBranch(ws, { trying: (t) => (tried = t) })).created).toBe(true);
    expect(tried).toEqual({ from: null, head: git(ws.dir, "rev-parse", "HEAD") });
    expect((await pushBranch(ws, { tried })).created).toBe(true);
    expect((await pushBranch(ws)).created).toBe(false);
    git(clone, "push", "--quiet", "--force", "origin", "main:refs/heads/ns/1");
    expect((await pushBranch(ws, { tried })).created).toBe(false);
  });
});

describe("stopping a step", () => {
  it("ends the read it waits on, though the connector doesn't listen, and says so to one that does", async () => {
    const t = flow([{ id: "m", name: "M", kind: "monitor", connector: "svc", tool: "look", input: { id: "m" }, rules: [], outputs: ["done"], everySec: 60 }], [{ from: "in", to: "m" }]);
    let ctx: { signal?: AbortSignal } = {};
    does = { m: (_i, c) => ((ctx = c), new Promise(() => {})) };
    await spin(t);
    expect(ctx.signal!.aborted).toBe(false);
    t.e.cancel(item(t).id);
    expect(ctx.signal!.aborted).toBe(true);
    // The step is over: nothing is left to wait for.
    await t.e.idle();
    expect(item(t).stage).toBe("cancelled");
  });

  it("never cuts off a write", async () => {
    const t = flow([act("w")], [{ from: "in", to: "w" }]);
    let ctx: { signal?: AbortSignal; willUndo?: unknown } = {};
    let finish!: (v: unknown) => void;
    does = { w: (_i, c) => ((ctx = c), new Promise((r) => (finish = r))) };
    await spin(t);
    expect(ctx.signal).toBeUndefined();
    expect(ctx.willUndo).toBeTypeOf("function");
    t.e.cancel(item(t).id);
    finish({ ok: true });
    await t.e.idle();
    expect(t.e.runs.toolCalls({ workId: item(t).id })).toEqual([expect.objectContaining({ tool: "write", ok: 1 })]);
  });

  it("starts no more writes, and undoes the one that was under way", async () => {
    const two = defineFunction({
      kind: "function",
      name: "two",
      title: "Two",
      step: "action",
      outputs: ["done"],
      run: async (c) => {
        const h = c.connectors.get("svc");
        await h.call("write", { id: "first" });
        await h.call("write", { id: "second" });
        return { output: "done" };
      },
    });
    const t = flow([{ id: "s", name: "S", kind: "action", connector: "svc", function: "two" }], [{ from: "in", to: "s" }], { also: two });
    let finish!: (v: unknown) => void;
    does = { first: () => new Promise((r) => (finish = r)) };
    await spin(t);
    t.e.cancel(item(t).id);
    finish({ ok: true, undo: { tool: "write", input: { id: "back" }, summary: "Put it back" } });
    await t.e.idle();
    expect(calls).toEqual(["first", "back"]);
  });

  it("doesn't end a call that others wait on too", async () => {
    const calls = new SharedCalls().for("c");
    const stop = new AbortController();
    const slow = () => new Promise<string>((ok, no) => (callSignal(5000).addEventListener("abort", () => no(new Error("cut off"))), setTimeout(() => ok("read"), 30)));
    const first = withSignal(stop.signal, () => calls.once("k", 60_000, slow));
    const batch = withSignal(stop.signal, () => calls.batch("b", 1, async (r: number[]) => (await slow(), r)));
    const second = calls.once("k", 60_000, slow);
    await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    expect(await Promise.all([first, second, batch])).toEqual(["read", "read", 1]);
  });

  it("reaches the network call itself, but not one that others share", async () => {
    const seen: AbortSignal[] = [];
    const g = await createGitHub({ apiBase: "https://gh.test", token: "t", fetch: ((_u: unknown, i: RequestInit) => (seen.push(i.signal!), new Promise((_, r) => i.signal!.addEventListener("abort", () => r(i.signal!.reason))))) as never });
    const stop = new AbortController();
    const e = withSignal(stop.signal, () => g.getIssue(R, 1)).catch((x: Error) => x);
    await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    expect(seen[0]!.aborted).toBe(true);
    expect((await e) as Error).toMatchObject({ name: "AbortError" });
    expect(withSignal(stop.signal, () => callSignal(1000)).aborted).toBe(true);
    expect(withSignal(stop.signal, () => shared(() => callSignal(1000))).aborted).toBe(false);
  });
});

describe("an outage a step meets itself", () => {
  const down = (code: string) => () => Promise.reject(new TypeError("fetch failed", { cause: err({ code }) }));
  it("in a module's function is waited for; a write with no answer isn't sent again", async () => {
    const t = flow([{ id: "f", name: "F", kind: "action", function: "fetches" }], [{ from: "in", to: "f" }]);
    does = { fetches: down("ECONNREFUSED") };
    await settle(t);
    expect(item(t).stage).toBe("running");
    expect(text(t)).toMatch(/can't be reached/);
    does = { fetches: down("ECONNRESET") };
    await settle(t, 61_000);
    expect(item(t).stage).toBe("needs_you");
    expect(text(t)).toMatch(/may or may not have happened/);
  });

  it("at an address nobody knows is waited for only when the connection has worked before", async () => {
    const t = flow([act("a")], [{ from: "in", to: "a" }]);
    does = { a: down("ENOTFOUND") };
    await settle(t);
    expect(item(t).stage).toBe("running");
    // Saved again two hours on, with an address that has never worked. (Its trigger's checks count too.)
    const reg = t.e.gateway;
    reg.worked = () => false;
    await settle(t, 61_000, 2);
    expect(item(t).stage).toBe("needs_you");
    expect(text(t)).toMatch(/"Service" hasn't worked since its settings were last saved: check its address/);
  });

  it("knows from its records whether a connection has worked since it was saved", async () => {
    const t = flow([act("a")], [{ from: "in", to: "a" }]);
    expect(t.e.gateway.worked!("svc")).toBe(false);
    await settle(t);
    expect(t.make().gateway.worked!("svc")).toBe(true);
    // Mistyped a minute later, in the same hour as a check that worked.
    t.clock.now += 60_000;
    t.e.store.putConfig("connector", { id: "svc", name: "Service", type: "svc", config: {}, enabled: true });
    expect(t.e.gateway.worked!("svc")).toBe(false);
  });
});

describe("an MCP server's errors", () => {
  it("reads only what programs print for an outage", () => {
    expect(statusIn("connect ECONNREFUSED 10.0.0.1:443", "read")).toBe(503);
    expect(statusIn("Request failed with status code 503", "read")).toBe(503);
    expect(statusIn("connect ECONNREFUSED 10.0.0.1:443", "write")).toBeUndefined();
    expect(statusIn("HTTP 504", "write")).toBe(504);
    for (const s of ["Issue 503 not found", "Error: 504 rows skipped", "timeout must be a number", "service unavailable in your plan"]) expect(statusIn(s, "read"), s).toBeUndefined();
  });

  const server = (onCall: string) => {
    const dir = temp();
    const file = path.join(dir, "s.mjs");
    fs.writeFileSync(
      file,
      `import { createInterface } from "node:readline";
const say = (id, result) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\\n");
createInterface({ input: process.stdin }).on("line", (l) => {
  const m = JSON.parse(l);
  if (m.method === "initialize") say(m.id, {});
  else if (m.method === "tools/list") say(m.id, { tools: [{ name: "get" }, { name: "put" }] });
  else if (m.method === "tools/call") { ${onCall} }
});`,
    );
    const reg = new Registry();
    reg.register(mcp);
    const g = new Gateway(reg, (id) => ({ id, name: "M", type: "mcp", config: { command: process.execPath, args: [file], readTools: ["get"] }, enabled: true }) as never, new MemorySecrets(), () => {});
    done.push(() => g.closeAll());
    return (tool: string, signal?: AbortSignal) => g.call({ worker: { id: "s", name: "S", grants: [{ connector: "m", access: "write" }] }, ...(signal ? { signal } : {}) }, "m", tool, {}).catch((e: unknown) => e);
  };

  it("an outage behind it is waited for by a read", async () => {
    const call = server(`say(m.id, { isError: true, content: [{ type: "text", text: "getaddrinfo EAI_AGAIN api.test" }] })`);
    expect(marksOf(await call("get"))).toEqual({ unavailable: true });
    expect(marksOf(await call("put"))).toEqual({});
  });

  it("a server that quits in the middle of a write may have done it", async () => {
    const e = await server(`process.exit(1)`)("put");
    expect(marksOf(e)).toEqual({ retry: false });
    expect((e as Error).message).toMatch(/may or may not have happened/);
  });

  it("a server that quits, or says nothing, isn't an outage", async () => {
    expect(marksOf(await server(`process.exit(1)`)("get"))).toEqual({});
    const c = new McpClient({ request: async () => Promise.reject(err({ code: "ETIMEDOUT" })), notify: async () => {}, close: async () => {}, alive: () => true });
    expect(outageOf(await c.callTool("get", {}).catch((x) => x))).toBeNull();
    const web = new McpClient({ request: async () => Promise.reject(err({ code: "ETIMEDOUT" })), notify: async () => {}, close: async () => {} });
    expect(outageOf(await web.callTool("get", {}).catch((x) => x))).toBe("not-sent");
  });

  it("one that can't be started is a setup mistake", async () => {
    const reg = new Registry();
    reg.register(mcp);
    const g = new Gateway(reg, (id) => ({ id, name: "M", type: "mcp", config: { command: "no-such-program-ns" }, enabled: true }) as never, new MemorySecrets(), () => {});
    const e = await g.call({ worker: { id: "s", name: "S", grants: [{ connector: "m", access: "write" }] } }, "m", "x", {}).catch((x: unknown) => x);
    expect(marksOf(e)).toEqual({ retry: false });
  });
});
