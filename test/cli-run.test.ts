import { describe, expect, it } from "vitest";
import { runPipelines, type RunDeps, type RunOpts } from "../src/cli/run.js";
import { NotRunning } from "../src/cli/client.js";
import { EXIT, type CallResult } from "../src/shared/protocol.js";

/** `ns run` with a fake engine behind injected deps. */

type Handler = (args: any) => unknown;
function world(o: { up?: boolean; handlers?: Record<string, Handler>; spawnError?: string | null; neverStarts?: boolean; tty?: boolean } = {}) {
  let up = o.up ?? false;
  let now = 1_000_000;
  const calls: { cmd: string; args: any }[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const spawned: number[] = [];
  const listeners: Record<string, (() => void)[]> = {};
  let key: ((b: Buffer | string) => void) | null = null;
  let polls = 0;
  const handlers: Record<string, Handler> = {
    "app.ping": () => ({ ok: true }),
    "app.status": () => ({ version: "1", home: "h", pid: 1, startedAt: "", uptimeSec: 1, node: "22", electron: null, paused: false, pausedProjects: [], pausedPipelines: [], storage: {} }),
    "pipeline.overview": () => [{ id: "a", name: "A", running: true, inFlight: 0, needsYou: 0, today: 0, errors: 0 }],
    "work.list": () => [],
    "needs.list": () => [],
    "limits.list": () => [],
    "pipeline.start": (a) => ({ id: a.id, running: true }),
    "pipeline.focus": (a) => ({ focus: a.ids }),
    "pipeline.check-now": () => ({ new: 0 }),
    "app.stop": () => ((up = false), { ok: true }),
    ...o.handlers,
  };
  const deps: RunDeps & { quit(): void } = {
    home: "H",
    version: "1.0",
    token: () => (up ? "t" : null),
    call: async (cmd, args) => {
      calls.push({ cmd, args });
      if (!up) throw new NotRunning("Night Shift isn't running.");
      if (cmd === "app.status") polls++;
      const h = handlers[cmd];
      if (!h) return { ok: true, result: null } as CallResult;
      try {
        return { ok: true, result: h(args) } as CallResult;
      } catch (e) {
        return { ok: false, error: { code: "failed", message: (e as Error).message } } as CallResult;
      }
    },
    spawnApp: async () => {
      spawned.push(now);
      if (!o.neverStarts) up = true;
      return o.spawnError ?? null;
    },
    sleep: async (ms) => void (now += ms),
    now: () => now,
    out: (s) => void out.push(s),
    err: (s) => void err.push(s),
    isTTY: !!o.tty,
    columns: () => 100,
    rows: () => 30,
    stdin: o.tty
      ? { setRawMode: () => {}, resume: () => {}, pause: () => {}, on: (_e, f) => void (key = f), off: () => {} }
      : null,
    signals: { on: (s, f) => void (listeners[s] ??= []).push(f), off: () => {} },
    quit: () => {},
  };
  return { deps, calls, out, err, spawned, listeners, press: (b: string) => key?.(b), polls: () => polls, drop: () => (up = false), cmds: () => calls.map((c) => c.cmd) };
}

const opts = (o: Partial<RunOpts> = {}): RunOpts => ({ names: ["a"], only: false, detach: false, untilIdle: false, plain: true, json: false, noColor: true, intervalSec: 1, ...o });

describe("ns run: attach or launch", () => {
  it("attaches without spawning", async () => {
    const w = world({ up: true });
    expect(await runPipelines(opts({ detach: true }), w.deps)).toBe(EXIT.ok);
    expect(w.spawned).toEqual([]);
    expect(w.cmds()).toContain("pipeline.start");
    expect(w.cmds()).not.toContain("app.stop");
  });

  it("spawns headless and waits for it", async () => {
    const w = world({ up: false });
    expect(await runPipelines(opts({ detach: true }), w.deps)).toBe(EXIT.ok);
    expect(w.spawned.length).toBe(1);
  });

  it("gives up after 30 s with a pointer to the log", async () => {
    const w = world({ up: false, neverStarts: true });
    expect(await runPipelines(opts(), w.deps)).toBe(EXIT.error);
    expect(w.err.join("\n")).toContain("didn't start headless");
    expect(w.err.join("\n")).toContain("host.log");
  });

  it("says why a development build can't start", async () => {
    const w = world({ up: false, spawnError: "This is a development build: run `npm run build` first." });
    expect(await runPipelines(opts(), w.deps)).toBe(EXIT.error);
    expect(w.err.join("\n")).toContain("npm run build");
  });
});

describe("ns run: starting pipelines", () => {
  it("prints a failed start, and stops the engine only when it started it", async () => {
    const bad = { "pipeline.start": () => { throw new Error("a has errors"); } };
    const here = world({ up: false, handlers: bad });
    expect(await runPipelines(opts(), here.deps)).toBe(EXIT.error);
    expect(here.err.join("\n")).toContain("a has errors");
    expect(here.cmds()).toContain("app.stop");
    const there = world({ up: true, handlers: bad });
    expect(await runPipelines(opts(), there.deps)).toBe(EXIT.error);
    expect(there.cmds()).not.toContain("app.stop");
  });

  it("--only needs a name, and sets the focus", async () => {
    const none = world({ up: true });
    expect(await runPipelines(opts({ only: true, names: [] }), none.deps)).toBe(EXIT.error);
    expect(none.err.join("\n")).toContain("--only");
    const w = world({ up: true });
    await runPipelines(opts({ only: true, detach: true }), w.deps);
    expect(w.calls.find((c) => c.cmd === "pipeline.focus")!.args).toEqual({ ids: ["a"] });
    expect(w.out.join("")).toContain("Focus stays on: a");
  });
});

describe("ns run: ending", () => {
  it("quit (SIGINT) clears the focus; an attached engine keeps running", async () => {
    const w = world({ up: true });
    const run = runPipelines(opts({ only: true }), w.deps);
    while (!w.listeners.SIGINT) await Promise.resolve();
    w.listeners.SIGINT![0]!();
    expect(await run).toBe(EXIT.ok);
    expect(w.calls.filter((c) => c.cmd === "pipeline.focus").map((c) => c.args)).toEqual([{ ids: ["a"] }, { ids: null }]);
    expect(w.cmds()).not.toContain("app.stop");
    expect(w.out.join("")).toContain("Left; Night Shift keeps running.");
  });

  it("quit stops an engine it started", async () => {
    const w = world({ up: false });
    const run = runPipelines(opts(), w.deps);
    while (!w.listeners.SIGINT) await Promise.resolve();
    w.listeners.SIGINT![0]!();
    expect(await run).toBe(EXIT.ok);
    expect(w.cmds()).toContain("app.stop");
    expect(w.out.join("")).toContain("Stopped Night Shift.");
  });

  it("Ctrl+C as a raw byte quits, and d detaches keeping the focus", async () => {
    const a = world({ up: true, tty: true });
    const ra = runPipelines(opts({ plain: false }), a.deps);
    while (!a.polls()) await Promise.resolve();
    a.press("\x03");
    expect(await ra).toBe(EXIT.ok);
    const b = world({ up: true, tty: true });
    const rb = runPipelines(opts({ plain: false, only: true }), b.deps);
    while (!b.polls()) await Promise.resolve();
    b.press("d");
    expect(await rb).toBe(EXIT.ok);
    expect(b.calls.filter((c) => c.cmd === "pipeline.focus").map((c) => c.args)).toEqual([{ ids: ["a"] }]);
    expect(b.out.join("")).toContain("Focus stays on: a");
  });

  it("exits 3 after two lost polls", async () => {
    const w = world({ up: true, handlers: { "work.list": () => { throw new Error("gone"); } } });
    expect(await runPipelines(opts(), w.deps)).toBe(EXIT.notRunning);
    expect(w.err.join("\n")).toContain("The engine stopped.");
  });
});

describe("ns run --until-idle", () => {
  const item = (stage: string) => ({ id: 7, pipeline: "a", stage, title: "t", steps: [] });
  /** An item that runs for one poll, then is in `end`. */
  const ending = (end: string, needs: unknown[] = []) => {
    let n = 0;
    return {
      "work.list": () => (n++ === 0 ? [item("running")] : end === "needs_you" ? [item("needs_you")] : []),
      "work.show": () => ({ stage: end }),
      "needs.list": () => (end === "needs_you" ? needs : []),
    };
  };

  it("0 when everything is done, and stops an engine it started", async () => {
    const w = world({ up: false, handlers: ending("done") });
    expect(await runPipelines(opts({ untilIdle: true }), w.deps)).toBe(EXIT.ok);
    expect(w.cmds()).toContain("pipeline.check-now");
    expect(w.cmds()).toContain("app.stop");
  });

  it("1 for a failed item, and no app.stop when attached", async () => {
    const w = world({ up: true, handlers: ending("failed") });
    expect(await runPipelines(opts({ untilIdle: true }), w.deps)).toBe(EXIT.error);
    expect(w.cmds()).not.toContain("app.stop");
  });

  it("1 for an item waiting on an error, 4 for one waiting on an approval", async () => {
    const e = world({ up: true, handlers: ending("needs_you", [{ id: 3, work_id: 7, kind: "error", question: "Retry?", pipeline: "a" }]) });
    expect(await runPipelines(opts({ untilIdle: true }), e.deps)).toBe(EXIT.error);
    const a = world({ up: true, handlers: ending("needs_you", [{ id: 3, work_id: 7, kind: "fn", question: "Post?", pipeline: "a", actions: [{}] }]) });
    expect(await runPipelines(opts({ untilIdle: true }), a.deps)).toBe(EXIT.waiting);
    expect(a.out.join("")).toContain("ns approve 3");
  });

  it("0 with nothing to run", async () => {
    const w = world({ up: true, handlers: { "pipeline.overview": () => [{ id: "a", running: false }] } });
    expect(await runPipelines(opts({ untilIdle: true, names: [] }), w.deps)).toBe(EXIT.ok);
    expect(w.out.join("")).toContain("Nothing to run.");
  });
});
