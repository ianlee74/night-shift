import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { periodEnd, periodStart } from "../src/core/budgets.js";
import { BUDGET_ASKER, Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, defineWorker, type IntakeItem } from "../src/sdk/index.js";

/** Budgets: period maths, what counts, provider and app budgets, and the per-item ceiling. */

let st: { tickets: IntakeItem[]; cost: Record<string, number | undefined>; source: Record<string, string>; used: string[]; answers: unknown[][]; asks: number; triageAsks: number };
beforeEach(() => {
  st = { tickets: [], cost: { a: 1, b: 1 }, source: { a: "vendor", b: "vendor" }, used: [], answers: [], asks: 2, triageAsks: 0 };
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
      return { value: { ok: true }, model: "m", usage: { inputTokens: 10, ...(cost === undefined ? {} : { costUsd: cost }), costSource: st.source[id] as "vendor" } };
    },
  }),
});
const triage = defineWorker({
  kind: "worker",
  name: "b-triage",
  title: "T",
  role: "triage",
  triage: async (w, ctx) => {
    for (let i = 0; i < st.triageAsks; i++) await ctx.ai.ask({ prompt: "t", schema: (z) => z.object({ ok: z.boolean() }) });
    return { kind: "ready", type: "doc", description: w.description };
  },
});
const builder = defineWorker({
  kind: "worker",
  name: "b-builder",
  title: "B",
  role: "builder",
  build: async (_w, ctx) => {
    st.answers.push(ctx.answers);
    for (let i = 0; i < st.asks; i++) await ctx.ai.ask({ prompt: "step", schema: (z) => z.object({ ok: z.boolean() }) });
    return { kind: "done", result: { kind: "doc", data: {} } };
  },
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
  for (const m of [tickets, provider, triage, builder]) r.register(m);
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "b-tickets", config: {}, enabled: true });
  s.putConfig("provider", { id: "a", name: "Alpha", type: "b-ai", config: { name: "a" }, isDefault: true });
  s.putConfig("provider", { id: "b", name: "Beta", type: "b-ai", config: { name: "b" } });
  s.setSetting("models.routing", { default: [{ provider: "a" }, { provider: "b" }] });
  const w = (id: string, role: string, module: string, extra: object = {}) =>
    s.putConfig("worker", { id, name: id, role, module, config: {}, grants: [], accepts: [], automation: true, enabled: true, cap: 1, priority: 0, intervalSec: 60, ...extra });
  w("triage", "triage", "b-triage", { grants: [{ connector: "tickets", access: "read" }] });
  w("builder", "builder", "b-builder", { accepts: [{ type: "doc" }] });
  s.putConfig("pipeline", { id: "p", name: "Docs", automation: true, intake: [{ connector: "tickets", query: {}, intervalSec: 60 }], triage: "triage", routes: [{ type: "doc" }], retries: [60, 600], expected: {} });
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
    await expect(cmd("budgets.set", { itemUsd: -1 })).rejects.toThrow(/positive/);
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
    expect(w.stage).toBe("building");
    expect(w.attempts).toBe(0);
    expect(w.reason).toMatch(/monthly budget .* is used up/);
    expect(w.not_before).toBeLessThanOrEqual(clock.now + 5 * 60_000);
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

describe("per-item ceiling", () => {
  // Triage spends $2 on the item; with a $1 ceiling the build doesn't start.
  const start = async () => {
    const t = setup();
    t.s.setSetting("budget.itemUsd", 1);
    st.triageAsks = 1;
    st.cost.a = 2;
    st.asks = 1;
    st.tickets = [one()];
    await t.settle();
    const w = t.s.listWork()[0]!;
    const n = t.s.listNeeds({ open: true, workId: w.id })[0]!;
    return { ...t, w, n };
  };

  it("stops before the next step and asks you", async () => {
    const { s, w, n, cmd } = await start();
    expect(s.work(w.id)!.stage).toBe("needs_you");
    expect(s.work(w.id)!.resume_stage).toBe("building");
    expect(n.worker).toBe(BUDGET_ASKER);
    expect(n.question).toMatch(/cost \$2\.00, reaching its \$1\.00 ceiling/);
    expect(st.answers).toEqual([]); // the builder never ran
    expect((await cmd("needs.list")).some((x: any) => x.id === n.id)).toBe(true);
  });

  it("Continue raises the ceiling by one step; the worker never sees the answer", async () => {
    const { e, s, w, n, settle } = await start();
    e.answer(n.id, { choice: "Continue" });
    expect(s.work(w.id)!.budget_usd).toBe(3); // max($2 spent, $1) + $1
    await settle();
    expect(st.answers).toEqual([[]]);
    // The build's $2 call takes it to $4, past $3; it had already started so it finishes.
    expect(s.work(w.id)!.stage).toBe("done");
  });

  it("a dollar amount sets the new ceiling; too low is refused", async () => {
    const { e, s, w, n, settle } = await start();
    expect(() => e.answer(n.id, { text: "$1.50" })).toThrow(/above \$2\.00/);
    expect(() => e.answer(n.id, { text: "lots" })).toThrow();
    e.answer(n.id, { text: "$25" });
    expect(s.work(w.id)!.budget_usd).toBe(25);
    await settle();
    expect(s.work(w.id)!.stage).toBe("done");
  });

  it("Stop fails the item and keeps what it made", async () => {
    const { e, s, w, n, settle } = await start();
    e.answer(n.id, { choice: "Stop" });
    await settle();
    expect(s.work(w.id)!.stage).toBe("failed");
    expect(s.timeline(w.id).map((t: any) => t.text).join("\n")).toMatch(/Stopped by you at its cost ceiling/);
    expect(st.answers).toEqual([]);
  });

  it("a pipeline's ceiling overrides the app's", async () => {
    const { s, e } = setup();
    s.setSetting("budget.itemUsd", 1);
    expect(e.ai.budgets.itemCeiling({ budget_usd: null, pipeline: "p" })).toBe(1);
    const p = s.getConfig("pipeline", "p")!;
    s.putConfig("pipeline", { ...p, itemBudgetUsd: 7 });
    expect(e.ai.budgets.itemCeiling({ budget_usd: null, pipeline: "p" })).toBe(7);
    expect(e.ai.budgets.itemCeiling({ budget_usd: 12, pipeline: "p" })).toBe(12);
  });
});
