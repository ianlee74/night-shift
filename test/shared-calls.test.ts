import { describe, expect, it } from "vitest";
import { Gateway, MemorySecrets } from "../src/core/gateway.js";
import { SharedCalls, SharedStore, type SharedClock } from "../src/core/shared-calls.js";

/** A clock the test moves; timers fire when it passes them. */
function fakeClock() {
  let now = 1_000;
  const timers: { at: number; fn: () => void }[] = [];
  const clock: SharedClock = { now: () => now, setTimer: (fn, ms) => timers.push({ at: now + ms, fn }) };
  return {
    clock,
    advance(ms: number) {
      now += ms;
      for (const t of timers.filter((t) => t.at <= now)) {
        timers.splice(timers.indexOf(t), 1);
        t.fn();
      }
    },
  };
}
const tick = () => new Promise((r) => setTimeout(r, 0));

describe("SharedStore.once", () => {
  it("runs concurrent calls for a key once", async () => {
    const s = new SharedStore(fakeClock().clock);
    let runs = 0;
    const run = async () => (runs++, "v");
    expect(await Promise.all([s.once("k", 1000, run), s.once("k", 1000, run)])).toEqual(["v", "v"]);
    expect(runs).toBe(1);
  });

  it("reuses a result for maxAge, then calls again", async () => {
    const c = fakeClock();
    const s = new SharedStore(c.clock);
    let runs = 0;
    const run = async () => ++runs;
    expect(await s.once("k", 1000, run)).toBe(1);
    c.advance(999);
    expect(await s.once("k", 1000, run)).toBe(1);
    c.advance(2);
    expect(await s.once("k", 1000, run)).toBe(2);
  });

  it("never hands a reader its own earlier result, but shares it with other readers", async () => {
    const s = new SharedStore(fakeClock().clock);
    const a = {};
    const b = {};
    let runs = 0;
    const run = async () => ++runs;
    expect(await s.once("k", 1000, run, a)).toBe(1);
    expect(await s.once("k", 1000, run, b)).toBe(1);
    expect(await s.once("k", 1000, run, a)).toBe(2);
    expect(await s.once("k", 1000, run, b)).toBe(2);
  });

  it("doesn't keep a failure", async () => {
    const s = new SharedStore(fakeClock().clock);
    await expect(s.once("k", 1000, async () => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(await s.once("k", 1000, async () => "ok")).toBe("ok");
  });

  it("keeps at most max entries, dropping the least recently used", async () => {
    const s = new SharedStore(fakeClock().clock, 150, 3);
    for (const k of ["a", "b", "c"]) await s.once(k, 1e6, async () => k);
    await s.once("a", 1e6, async () => "again"); // touch a
    await s.once("d", 1e6, async () => "d");
    expect(s.size).toBe(3);
    let reran = false;
    await s.once("b", 1e6, async () => ((reran = true), "b"));
    expect(reran).toBe(true);
    expect(await s.once("a", 1e6, async () => "x")).toBe("a");
  });
});

describe("SharedStore.batch", () => {
  it("gathers requests made in the window, runs them together and returns each its own result", async () => {
    const c = fakeClock();
    const s = new SharedStore(c.clock);
    const seen: number[][] = [];
    const run = async (reqs: number[]) => (seen.push(reqs), reqs.map((r) => r * 10));
    const a = s.batch("k", 1, run);
    const b = s.batch("k", 2, run);
    c.advance(100);
    const late = s.batch("k", 3, run); // still the same window
    c.advance(60);
    expect(await Promise.all([a, b, late])).toEqual([10, 20, 30]);
    expect(seen).toEqual([[1, 2, 3]]);
    // A later request opens a new window.
    const next = s.batch("k", 4, run);
    c.advance(151);
    expect(await next).toBe(40);
    expect(seen).toEqual([[1, 2, 3], [4]]);
  });

  it("runs separate keys separately", async () => {
    const c = fakeClock();
    const s = new SharedStore(c.clock);
    const seen: string[] = [];
    const run = (k: string) => async (reqs: number[]) => (seen.push(`${k}${reqs}`), reqs);
    const p = [s.batch("x", 1, run("x")), s.batch("y", 2, run("y"))];
    c.advance(150);
    await Promise.all(p);
    expect(seen.sort()).toEqual(["x1", "y2"]);
  });

  it("gives every caller the error", async () => {
    const c = fakeClock();
    const s = new SharedStore(c.clock);
    const run = async (): Promise<number[]> => Promise.reject(new Error("boom"));
    const p = [s.batch("k", 1, run), s.batch("k", 2, run)].map((x) => x.then(() => "ok", (e: Error) => e.message));
    c.advance(150);
    expect(await Promise.all(p)).toEqual(["boom", "boom"]);
  });
});

describe("SharedCalls", () => {
  it("keeps one store per connection and clears it on request", async () => {
    const calls = new SharedCalls(fakeClock().clock);
    expect(calls.for("a")).toBe(calls.for("a"));
    expect(calls.for("a")).not.toBe(calls.for("b"));
    const first = calls.for("a");
    await first.once("k", 1e6, async () => 1);
    calls.clear("a");
    expect(calls.for("a")).not.toBe(first);
    expect(first.size).toBe(0);
  });
});

describe("Gateway shared calls", () => {
  it("gives every instance of a connection one store, and drops it on reset", async () => {
    const seen: unknown[] = [];
    const registry = {
      connectors: new Map([
        [
          "t",
          {
            type: "t",
            forPipeline: (whole: unknown, use: unknown) => ({ whole, use }),
            create: (ctx: { shared?: unknown }) => (seen.push(ctx.shared), { tools: () => [] }),
          },
        ],
      ]),
    };
    const gw = new Gateway(registry as never, () => ({ id: "c", name: "C", type: "t", enabled: true, config: {} }) as never, new MemorySecrets(), () => {}, () => {}, (p) => (p === "none" ? undefined : { for: p }));
    await gw.instance("c", "p1");
    await gw.instance("c", "p2");
    await gw.instance("c");
    expect(new Set(seen).size).toBe(1);
    expect(seen[0]).toBeTruthy();
    await gw.reset("c");
    await gw.instance("c", "p1");
    expect(seen.length).toBe(4);
    expect(seen[3]).not.toBe(seen[0]);
    await tick();
  });
});
