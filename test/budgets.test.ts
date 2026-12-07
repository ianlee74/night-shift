import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { periodEnd, periodStart } from "../src/core/budgets.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, type IntakeItem } from "../src/sdk/index.js";

/** Budgets: period maths, what counts, provider, app and pipeline budgets. */

let st: { tickets: IntakeItem[]; cost: Record<string, number | undefined>; source: Record<string, string>; used: string[] };
beforeEach(() => {
  st = { tickets: [], cost: { a: 1, b: 1 }, source: { a: "vendor", b: "vendor" }, used: [] };
});
const one = (ref = "T1"): IntakeItem => ({ ref, title: `Ticket ${ref}`, body: "x", version: "1" });

const tickets = defineConnector({
  kind: "connector",
  type: "b-tickets",
  title: "Tickets",
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: st.tickets, cursor: null }) } }),
});
const provider = defineProvider({
  kind: "provider",
  type: "b-ai",
  title: "AI",
  create: (c) => ({
    ask: async () => {
      const id = String((c as { id?: string }).id ?? c.config?.name);
      st.used.push(id);
      const cost = st.cost[id];
      return { value: { output: "go", reason: "r" }, model: "m", usage: { inputTokens: 10, ...(cost === undefined ? {} : { costUsd: cost }), costSource: st.source[id] as "vendor" } };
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

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-budget-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  // Wednesday 2026-12-02, 10:00 local.
  const clock = { now: new Date(2026, 11, 2, 10, 0, 0).getTime() };
  const r = new Registry();
  for (const m of [tickets, provider]) r.register(m);
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "b-tickets", config: {}, enabled: true });
  s.putConfig("provider", { id: "a", name: "Alpha", type: "b-ai", config: { name: "a" }, isDefault: true });
  s.putConfig("provider", { id: "b", name: "Beta", type: "b-ai", config: { name: "b" } });
  s.setSetting("models.routing", { default: [{ provider: "a" }, { provider: "b" }] });
  // Two AI steps per ticket, so each item makes two calls.
  s.putConfig("pipeline", {
    id: "p",
    name: "Docs",
    running: true,
    retries: [60, 600],
    triggers: [{ id: "in", kind: "connector", connector: "tickets", intervalSec: 60 }],
    steps: [
      { id: "one", name: "One", kind: "decision", method: "ai", prompt: "t", outputs: ["go"] },
      { id: "two", name: "Two", kind: "decision", method: "ai", prompt: "t", outputs: ["go"] },
    ],
    edges: [
      { from: "in", to: "one" },
      { from: "one", output: "go", to: "two" },
    ],
  } as never);
  const settle = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await e.idle();
    }
  };
  const cmd = async (name: string, args: object = {}) => {
    const r = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
    if (!r.ok) throw new Error(r.error.message);
    return r.result;
  };
  const record = (provider: string, costUsd: number | undefined, costSource: string, extra: object = {}) =>
    s.recordAi({ kind: "ask", provider, model: "m", task: "quick", reason: "", durationMs: 1, ok: true, usage: { ...(costUsd === undefined ? {} : { costUsd }), costSource }, ...extra });
  return { e, s, clock, settle, cmd, record };
}

describe("budget periods", () => {
  it("days start at midnight, weeks on Monday, months on the 1st", () => {
    const wed = new Date(2026, 11, 2, 10).getTime();
    expect(new Date(periodStart("day", wed))).toEqual(new Date(2026, 11, 2));
    expect(new Date(periodEnd("day", wed))).toEqual(new Date(2026, 11, 3));
    expect(new Date(periodStart("week", wed))).toEqual(new Date(2026, 10, 30));
    expect(new Date(periodEnd("week", wed))).toEqual(new Date(2026, 11, 7));
    const sun = new Date(2026, 11, 6, 23).getTime();
    expect(new Date(periodStart("week", sun))).toEqual(new Date(2026, 10, 30));
    expect(new Date(periodStart("month", wed))).toEqual(new Date(2026, 11, 1));
    expect(new Date(periodEnd("month", wed))).toEqual(new Date(2027, 0, 1));
  });
});

describe("budgets", () => {
  it("counts billed cost; API-equivalent only when asked; unknown costs are counted, not guessed", async () => {
    const { e, record, cmd } = setup();
    record("a", 2, "vendor");
    record("a", 3, "price");
    record("a", 5, "api-equivalent");
    record("a", undefined, "unknown");
    e.ai.budgets.set([
      { id: "billed", scope: "app", period: "day", limitUsd: 100 },
      { id: "all", scope: "app", period: "day", limitUsd: 100, includeEquivalent: true },
    ]);
    const [billed, all] = e.ai.budgets.states();
    expect(billed).toMatchObject({ spent: 5, unknownCalls: 1, state: "ok" });
    expect(all!.spent).toBe(10);
    const list = await cmd("budgets.list");
    expect(list.budgets[0]).toMatchObject({ id: "billed", spent: 5, unknownCalls: 1, warnAt: 0.8 });
  });

  it("rejects bad budgets", async () => {
    const { cmd } = setup();
    await expect(cmd("budgets.set", { budgets: [{ id: "x", scope: "pipeline", period: "day", limitUsd: 5 }] })).rejects.toThrow(/needs its pipeline/);
    await expect(cmd("budgets.set", { budgets: [{ id: "x", scope: "app", period: "day", limitUsd: 0 }] })).rejects.toThrow();
  });

  it("a provider over its budget is passed over for the next choice", async () => {
    const { e, s, settle, record } = setup();
    record("a", 10, "vendor");
    e.ai.budgets.set([{ id: "alpha", scope: "provider", target: "a", period: "day", limitUsd: 10 }]);
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("done");
    expect(st.used).toEqual(["b", "b"]);
    const calls = s.aiCalls(w.id) as any[];
    expect(calls[0].reason).toMatch(/Alpha is over its budget/);
  });

  it("an app budget at its limit holds new work without using a retry, and frees it when raised", async () => {
    const { e, s, settle, record, cmd, clock } = setup();
    e.ai.budgets.set([{ id: "app", scope: "app", period: "month", limitUsd: 4, warnAt: 0.5 }]);
    record("a", 3, "vendor");
    expect((await cmd("engine.attention")).some((a: any) => a.key === "budget:app" && /past 50%/.test(a.text))).toBe(true);
    record("a", 1, "vendor");
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    const b = e.runs.branches(w.id)[0]!;
    expect(w.stage).toBe("running");
    expect(b.status).toBe("ready");
    expect(b.attempts).toBe(0);
    expect(b.reason).toMatch(/monthly budget .* is used up/);
    expect(b.not_before).toBeLessThanOrEqual(clock.now + 5 * 60_000);
    expect(st.used).toEqual([]);
    expect((await cmd("limits.list")).find((r: any) => r.kind === "budget")).toMatchObject({ state: "over" });
    await cmd("budgets.set", { budgets: [{ id: "app", scope: "app", period: "month", limitUsd: 40 }] });
    clock.now += 5 * 60_000 + 1;
    await settle();
    expect(s.work(w.id)!.stage).toBe("done");
  });

  it("a pipeline budget holds only that pipeline", () => {
    const { e, record } = setup();
    record("a", 5, "vendor", { pipeline: "p" });
    e.ai.budgets.set([{ id: "docs", scope: "pipeline", target: "p", period: "week", limitUsd: 5 }]);
    expect(e.ai.scopeBlocked("p")?.code).toBe("budget");
    expect(e.ai.scopeBlocked("other")).toBeNull();
    expect(e.ai.scopeBlocked(undefined)).toBeNull();
  });
});
