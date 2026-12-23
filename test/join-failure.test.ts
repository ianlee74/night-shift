import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import type { PipelineConfig } from "../src/core/graph.js";
import { brokenJoins, headsFor } from "../src/core/join-failure.js";
import { Registry } from "../src/core/modules.js";
import { OUTAGE_MAX_MS, OUTAGE_RECHECK_MS } from "../src/core/step-errors.js";
import { defineConnector, defineFunction, defineProvider } from "../src/sdk/index.js";

/** Rules 1 to 7 of docs/STEP-STANDARD.md, on a running engine. */

type Do = () => unknown;
let calls: string[] = [];
/** What each write (by its `id` input) does; nothing here means it works. */
let does: Record<string, Do> = {};
let asks: (AbortSignal | undefined)[] = [];
beforeEach(() => {
  calls = [];
  does = {};
  asks = [];
});

const svc = defineConnector({
  kind: "connector",
  type: "svc",
  title: "Service",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [
      { name: "write", access: "write", description: "Writes", input: (z) => z.object({ id: z.string() }) },
      { name: "label", access: "write", repeatable: true, description: "Writes the same thing each time", input: (z) => z.object({ id: z.string() }) },
      { name: "find_pr", access: "read", description: "The open one", input: (z) => z.object({ repo: z.string(), branch: z.string() }) },
      { name: "close_pr", access: "write", description: "Closes it", input: (z) => z.object({ ref: z.string() }) },
      { name: "delete_branch", access: "write", description: "Deletes it", input: (z) => z.object({ repo: z.string(), branch: z.string() }) },
      { name: "look", access: "read", description: "Reads", input: (z) => z.object({ id: z.string() }) },
    ],
    call: async (tool, input) => {
      const id = (input as { id?: string }).id ?? tool;
      calls.push(id);
      return (await does[id]?.()) ?? { ok: true };
    },
    intake: { poll: async () => ({ items: [{ ref: "1", title: "One", body: "", version: "1" }], cursor: null }) },
  }),
});
/** An action function that isn't done the first time: it asks to be run again. */
const later = defineFunction({
  kind: "function",
  name: "later",
  title: "Later",
  step: "action",
  outputs: ["done"],
  run: async () => {
    calls.push("later");
    return ((await does.later?.()) ?? { output: "done" }) as { output: string };
  },
});
const ai = defineProvider({
  kind: "provider",
  type: "slow-ai",
  title: "Slow AI",
  create: () => ({
    ask: (req) => {
      asks.push(req.signal);
      return new Promise((_, reject) => req.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
    },
  }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function setup(p: { steps: unknown[]; edges: unknown[]; retries?: number[] }, o: { stepLimitMs?: number } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-join-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  const reg = new Registry();
  reg.register(svc);
  reg.register(ai);
  reg.register(later);
  const make = () => new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now, ...o });
  const e = make();
  e.store.putConfig("connector", { id: "svc", name: "Service", type: "svc", config: {}, enabled: true });
  e.store.putConfig("provider", { id: "ai", name: "AI", type: "slow-ai", config: {}, isDefault: true });
  e.store.putConfig("pipeline", { id: "p", name: "P", running: true, retries: [], triggers: [{ id: "in", kind: "connector", connector: "svc", intervalSec: 60 }], ...p } as never);
  const settle = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await e.idle();
    }
  };
  /** Ticks without waiting for steps that hang. */
  const spin = async (rounds = 5) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
  };
  const item = () => e.store.listWork({ limit: 5 })[0]!;
  return {
    e,
    clock,
    settle,
    spin,
    item,
    make,
    field: (k: string) => e.itemFields(item())[k],
    at: (step: string) => e.runs.branches(item().id).filter((b) => b.step === step),
    open: () => e.store.listNeeds({ open: true, workId: item().id }),
    ran: (step: string) => e.runs.stepRuns(item().id).filter((r) => r.step === step && r.status === "ok").length,
  };
}

const act = (id: string, x: object = {}) => ({ id, name: id.toUpperCase(), kind: "action", connector: "svc", tool: "write", input: { id }, ...x });
const boom = () => {
  throw new Error("boom");
};
const httpError = (status: number) => () => {
  throw Object.assign(new Error(`HTTP ${status}`), { status });
};
/** in → split → a, b, c → j → end; every error → handler when `wired`. */
const fan = (o: { wired?: boolean; join?: object; retries?: number[]; steps?: Record<string, object> } = {}) => ({
  ...(o.retries ? { retries: o.retries } : {}),
  steps: [act("split"), ...["a", "b", "c"].map((x) => act(x, o.steps?.[x])), { id: "j", name: "J", kind: "join", ...o.join }, act("end"), ...(o.wired ? [act("handler")] : [])],
  edges: [
    { from: "in", to: "split" },
    ...["a", "b", "c"].flatMap((x) => [{ from: "split", output: "done", to: x }, { from: x, output: "done", to: "j" }, ...(o.wired ? [{ from: x, output: "error", to: "handler" }] : [])]),
    { from: "j", output: "done", to: "end" },
  ],
});

describe("a branch into a Join fails", () => {
  it("runs the error handler once and never the Join, however many fail", async () => {
    const t = setup(fan({ wired: true, retries: [60, 600] }));
    does = { a: boom, b: boom, c: boom };
    await t.settle();
    t.clock.now += 61_000;
    await t.settle();
    t.clock.now += 601_000;
    await t.settle();
    expect(calls.filter((c) => c === "handler")).toHaveLength(1);
    expect(calls).not.toContain("end");
    expect(t.ran("j")).toBe(0);
    expect(t.item().stage).toBe("done");
  });

  it("says which step failed and what became of the others", async () => {
    const t = setup(fan({ wired: true, steps: { b: { retries: [600] } } }));
    does = { a: boom, b: boom };
    // c has arrived at the Join, b waits for a retry, a fails for good.
    await t.settle();
    expect(t.field("error")).toBe("boom");
    expect(t.field("error_step")).toBe("A");
    expect(t.field("error_branches")).toMatch(/B/);
    expect(t.field("error_branches")).toMatch(/C/);
    expect(t.at("b")[0]).toMatchObject({ status: "cancelled", reason: "Stopped because A failed." });
    expect(t.at("j").map((b) => b.status)).not.toContain("joined");
    expect(t.ran("handler")).toBe(1);
  });

  it("lets an action that's under way finish, keeps what it did, and goes no further", async () => {
    const t = setup(fan({ wired: true, steps: { b: { save: { made: "ref" } } } }));
    let done!: (v: unknown) => void;
    does = { a: boom, b: () => new Promise((r) => (done = r)) };
    await t.spin();
    expect(t.at("b")[0]!.status).toBe("running");
    expect(t.field("error_branches")).toMatch(/Finishing, then stopping: B/);
    done({ ref: "x-1" });
    await t.settle();
    expect(t.field("made")).toBe("x-1");
    expect(t.at("b")[0]!.status).toBe("cancelled");
    expect(t.ran("b")).toBe(1);
    expect(t.ran("j")).toBe(0);
    expect(t.item().stage).toBe("done");
  });

  it("an action let finish that fails too asks nothing and runs no handler", async () => {
    const t = setup(fan({ wired: true, retries: [] }));
    let fail!: (e: Error) => void;
    does = { a: boom, b: () => new Promise((_, r) => (fail = r)) };
    await t.spin();
    fail(new Error("late"));
    await t.settle();
    expect(calls.filter((c) => c === "handler")).toHaveLength(1);
    expect(t.open()).toHaveLength(0);
    expect(t.field("error")).toBe("boom");
    expect(t.item().stage).toBe("done");
  });

  it("aborts an AI step at once, and withdraws a question", async () => {
    const t = setup(
      fan({
        wired: true,
        steps: { b: { kind: "decision", method: "ai", prompt: "x", outputs: ["done"], connector: undefined, tool: undefined, input: undefined }, c: { kind: "ask", question: "ok?", outputs: ["done"], connector: undefined, tool: undefined, input: undefined } },
      }),
    );
    let fail!: (e: Error) => void;
    does = { a: () => new Promise((_, r) => (fail = r)) };
    await t.spin();
    expect(t.open()).toHaveLength(1);
    expect(asks).toHaveLength(1);
    let go!: (v: unknown) => void;
    does.handler = () => new Promise((r) => (go = r));
    fail(new Error("boom"));
    await t.spin();
    // Before the item ends, which would withdraw it anyway.
    expect(asks[0]!.aborted).toBe(true);
    expect(t.item().stage).toBe("running");
    expect(t.open()).toHaveLength(0);
    go({});
    await t.settle();
    expect(t.item().stage).toBe("done");
  });

  it("with no error line, asks once and holds the others until you answer; Retry lets them go", async () => {
    const two = fan({ steps: { b: { retries: [60] } } });
    const t = setup(two);
    does = { a: boom, b: boom };
    await t.settle();
    expect(t.open()).toHaveLength(1);
    does = {};
    t.clock.now += 61_000;
    await t.settle();
    expect(calls.filter((c) => c === "b")).toHaveLength(1);
    expect(t.at("b")[0]!.reason).toMatch(/^Waiting: A failed/);
    // Nothing can go on without you, so its place goes to another item.
    expect(t.item().slot).toBe(0);
    t.e.answer(t.open()[0]!.id, { choice: "Retry" });
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(calls.filter((c) => c === "end")).toHaveLength(1);
  });

  it("Stop branch stops the others; retrying the item puts them all back", async () => {
    const t = setup(fan({ steps: { b: { retries: [600] } } }));
    does = { a: boom, b: boom };
    await t.settle();
    t.e.answer(t.open()[0]!.id, { choice: "Stop branch" });
    await t.settle();
    expect(t.item().stage).toBe("failed");
    does = {};
    t.e.retry(t.item().id);
    await t.settle();
    expect(t.item().stage).toBe("done");
    // c had arrived: it isn't run again. b had failed once: it is.
    expect(calls.filter((c) => c === "c")).toHaveLength(1);
    expect(calls.filter((c) => c === "b")).toHaveLength(2);
    expect(calls.filter((c) => c === "end")).toHaveLength(1);
  });

  it("one let finish that only asked to run again later is picked up there by a retry", async () => {
    const t = setup(fan({ steps: { b: { function: "later", connector: undefined, tool: undefined, input: undefined } } }));
    let fail!: (e: Error) => void;
    let wait!: (v: unknown) => void;
    does = { a: () => new Promise((_, r) => (fail = r)), later: () => new Promise((r) => (wait = r)) };
    await t.spin();
    fail(new Error("boom"));
    await t.spin();
    t.e.answer(t.open()[0]!.id, { choice: "Stop branch" });
    wait({ wait: 5 });
    await t.settle();
    expect(t.item().stage).toBe("failed");
    does = {};
    t.e.retry(t.item().id);
    await t.settle();
    expect(calls.filter((c) => c === "later")).toHaveLength(2);
    expect(t.at("j")).toHaveLength(3);
    expect(t.item().stage).toBe("done");
  });

  it("Retry from the failed step, after its handler asked, puts the others back too", async () => {
    const p = fan({ wired: true, join: { join: "all" } });
    p.steps = p.steps.map((s) => ((s as { id: string }).id === "handler" ? { id: "handler", name: "H", kind: "ask", question: "?", outputs: ["ok"] } : s)) as never;
    const t = setup(p);
    does = { a: boom };
    await t.settle();
    expect(t.item().stage).toBe("needs_you");
    does = {};
    t.e.retryFrom(t.item().id, { step: "a", version: "pinned" });
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(calls.filter((c) => c === "b")).toHaveLength(1);
    expect(calls.filter((c) => c === "end")).toHaveLength(1);
  });

  it("Let the others finish: the Join goes on with what arrives", async () => {
    const t = setup(fan({ wired: true, join: { onFailure: "continue" } }));
    does = { a: boom, b: boom };
    await t.settle();
    expect(calls.filter((c) => c === "handler")).toHaveLength(2);
    expect(calls.filter((c) => c === "end")).toHaveLength(1);
  });

  it("stops nothing when the error line leads on to the Join", async () => {
    const p = fan();
    p.edges.push({ from: "a", output: "error", to: "j" });
    const t = setup(p);
    does = { a: boom };
    await t.settle();
    expect(t.at("b")[0]!.status).toBe("done");
    expect(calls.filter((c) => c === "end")).toHaveLength(1);
  });

  it("a handler that goes back to before the split starts it over, once", async () => {
    const p = fan({ wired: true });
    p.edges.push({ from: "handler", output: "done", to: "split" });
    const t = setup(p);
    does = { a: boom, b: boom, handler: () => void (does = {}) };
    await t.settle(14);
    expect(calls.filter((c) => c === "split")).toHaveLength(2);
    expect(calls.filter((c) => c === "end")).toHaveLength(1);
    expect(t.item().stage).toBe("done");
  });

  it("a branch that doesn't lead to the Join isn't touched", async () => {
    const p = fan({ wired: true });
    p.steps.push(act("side", { retries: [60] }));
    p.edges.push({ from: "split", output: "done", to: "side" });
    const t = setup(p);
    does = { a: boom, side: boom };
    await t.settle();
    expect(t.at("side")[0]!.status).toBe("ready");
    does = {};
    t.clock.now += 61_000;
    await t.settle();
    expect(t.ran("side")).toBe(1);
  });

  it("a stopped action cut off by a restart asks nothing", async () => {
    const t = setup(fan({ wired: true }));
    does = { a: boom, b: () => new Promise(() => {}) };
    await t.spin();
    const e2 = t.make();
    e2.recover();
    expect(e2.store.listNeeds({ open: true, workId: t.item().id })).toHaveLength(0);
    expect(t.at("b")[0]!.status).toBe("cancelled");
  });
});

describe("which Joins a failure breaks", () => {
  const g = (steps: string[], edges: string[], cont: string[] = []) =>
    ({
      triggers: [{ id: "in" }],
      steps: steps.map((id) => ({ id, kind: /^j/.test(id) ? "join" : "action", ...(cont.includes(id) ? { onFailure: "continue" } : {}) })),
      edges: edges.map((e) => {
        const [from, output, to] = e.split(" ");
        return { from, output, to };
      }),
    }) as unknown as PipelineConfig;

  it("a split inside a loop isn't taken for a fresh start", () => {
    const x = g(["s", "f", "b", "n", "x", "y", "j", "ask"], ["in - s", "s d f", "s d b", "f d j", "b d n", "n d x", "n d y", "x d j", "y d j", "j d ask", "ask again s"]);
    expect(brokenJoins(x, "f")).toEqual(["j"]);
    expect(headsFor(x, "b", ["j"])).toBe(true);
    expect(headsFor(x, "ask", ["j"])).toBe(false);
  });

  it("a step after the Join doesn't break it, even when it can loop back", () => {
    const x = g(["s", "a", "b", "j", "f"], ["in - s", "s d a", "s d b", "a d j", "b d j", "j d f", "f again s"]);
    expect(brokenJoins(x, "f")).toEqual([]);
  });

  it("an error line that retries the step itself is handled", () => {
    const x = g(["s", "f", "b", "w", "j"], ["in - s", "s d f", "s d b", "f d j", "b d j", "f error w", "w d f"]);
    expect(brokenJoins(x, "f")).toEqual([]);
    expect(brokenJoins(x, "f", true)).toEqual(["j"]);
  });

  it("later Joins break too, but not past one that lets the others finish", () => {
    const e = ["in - s", "s d f", "s d b", "s d c", "f d j1", "b d j1", "j1 d j2", "c d j2"];
    expect(brokenJoins(g(["s", "f", "b", "c", "j1", "j2"], e), "f").sort()).toEqual(["j1", "j2"]);
    expect(brokenJoins(g(["s", "f", "b", "c", "j1", "j2"], e, ["j1"]), "f")).toEqual([]);
  });
});

describe("how a step fails", () => {
  const one = (x: object = {}, retries = [60, 600]) => ({ retries, steps: [act("a", x)], edges: [{ from: "in", to: "a" }] });

  it("a write that got no answer isn't tried again by itself", async () => {
    const t = setup(one());
    does = { a: httpError(504) };
    await t.settle();
    expect(t.open()[0]!.question).toMatch(/may or may not have happened/);
    t.clock.now += 700_000;
    await t.settle();
    expect(calls).toEqual(["a"]);
  });

  it("a repeatable write that got no answer waits and is tried again", async () => {
    const t = setup(one({ tool: "label" }));
    does = { a: httpError(504) };
    await t.settle();
    expect(t.open()).toHaveLength(0);
    does = {};
    t.clock.now += OUTAGE_RECHECK_MS + 1;
    await t.settle();
    expect(t.item().stage).toBe("done");
  });

  it("a repeatable built-in function starts over after a write with no answer, and skips what's done", async () => {
    const t = setup({ steps: [{ id: "a", name: "A", kind: "action", function: "close-prs", input: { repo: "o/r", branch: "b", deleteBranches: true } }], edges: [{ from: "in", to: "a" }] });
    let open = true;
    does = {
      find_pr: () => (open ? { ref: "o/r#1" } : { ref: "o/r#1", fromFork: true }),
      close_pr: () => void (open = false),
      delete_branch: httpError(504),
    };
    await t.settle();
    expect(t.open()).toHaveLength(0);
    does.delete_branch = () => ({});
    t.clock.now += OUTAGE_RECHECK_MS + 1;
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(calls.filter((c) => c === "close_pr")).toHaveLength(1);
    expect(calls.filter((c) => c === "delete_branch")).toHaveLength(2);
  });

  it("an outage uses no retry, and becomes an error after two hours", async () => {
    const t = setup(one());
    does = { a: httpError(503) };
    for (let ms = 0; ms < OUTAGE_MAX_MS; ms += OUTAGE_RECHECK_MS) {
      await t.settle(2);
      expect(t.at("a")[0]).toMatchObject({ status: "ready", attempts: 0 });
      t.clock.now += OUTAGE_RECHECK_MS + 1;
    }
    await t.settle();
    expect(t.open()).toHaveLength(1);
  });

  it("a rate limit waits until the service says, using no retry", async () => {
    const t = setup(one());
    const until = new Date(t.clock.now + 40 * 60_000);
    does = {
      a: () => {
        throw Object.assign(new Error("rate limited"), { status: 429, until });
      },
    };
    await t.settle();
    expect(t.at("a")[0]).toMatchObject({ status: "ready", attempts: 0, not_before: until.getTime() });
  });

  it("a write that's done isn't repeated when a rule on its result fails", async () => {
    const t = setup(one({ rules: [{ if: "result.x ==", then: "never" }] }));
    await t.settle();
    expect(calls).toEqual(["a"]);
    expect(t.open()[0]!.question).toMatch(/was done/);
  });

  it("bad input fails at once, without the retries", async () => {
    const t = setup(one({ input: {} }));
    await t.settle();
    expect(t.open()).toHaveLength(1);
    expect(calls).toHaveLength(0);
  });

  it("a step that hangs is ended; a write asks, a read is retried", async () => {
    const t = setup(one(), { stepLimitMs: 30 });
    does = { a: () => new Promise(() => {}) };
    await t.spin(2);
    await new Promise((r) => setTimeout(r, 60));
    expect(t.open()[0]!.question).toMatch(/may or may not have happened/);

    calls = [];
    const m = setup({ retries: [60], steps: [{ id: "a", name: "A", kind: "monitor", connector: "svc", tool: "look", input: { id: "a" }, rules: [{ if: "result.ok", then: "yes" }] }], edges: [{ from: "in", to: "a" }] }, { stepLimitMs: 30 });
    await m.spin(2);
    await new Promise((r) => setTimeout(r, 60));
    expect(m.at("a")[0]).toMatchObject({ status: "ready", attempts: 1 });
  });
});
