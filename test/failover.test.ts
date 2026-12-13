import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProviderConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, type IntakeItem, type ProviderRunRequest } from "../src/sdk/index.js";

/** Job chains standing in for a held account: routing to a stand-in, guards, and moving a session (resume or handoff). */

interface Run {
  provider: string;
  req: ProviderRunRequest;
}
let st: {
  tickets: IntakeItem[];
  runs: Run[];
  asks: string[];
  /** The next run on this provider fails with this (once). */
  fail: Record<string, "usage_limit" | "boom" | "early" | undefined>;
  scope: Record<string, string | undefined>;
  cost: number;
  useRun: boolean;
};
beforeEach(() => {
  st = { tickets: [], runs: [], asks: [], fail: {}, scope: {}, cost: 1, useRun: true };
});
const one = (ref = "T1"): IntakeItem => ({ ref, title: `Ticket ${ref}`, body: "make the thing", version: "1" });
const perr = (code: string, message: string, resetsAt?: string) => Object.assign(new Error(message), { code, resetsAt });

const tickets = defineConnector({
  kind: "connector",
  type: "f-tickets",
  title: "Tickets",
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: st.tickets, cursor: null }) } }),
});
const runner = defineProvider({
  kind: "provider",
  type: "f-ai",
  title: "AI",
  create: (c) => {
    const id = String((c.config as { name: string }).name);
    return {
      ...(st.scope[id] ? { sessionScope: () => st.scope[id]! } : {}),
      ask: async (req) => {
        st.asks.push(`${id}:${req.prompt.slice(0, 40)}`);
        return { value: { output: "done", reason: "r" }, model: "m", usage: { costUsd: st.cost, costSource: "vendor" as const } };
      },
      run: async (req) => {
        st.runs.push({ provider: id, req });
        if (st.fail[id] === "early") {
          st.fail[id] = undefined;
          throw new Error("couldn't start");
        }
        fs.mkdirSync(path.dirname(req.transcriptPath), { recursive: true });
        fs.appendFileSync(req.transcriptPath, JSON.stringify({ text: `${id} edited main.ts (turn ${st.runs.length})` }) + "\n");
        const f = st.fail[id];
        if (f) {
          st.fail[id] = undefined;
          if (f === "usage_limit") throw perr("usage_limit", "limit reached", new Date(Date.parse("2026-12-02T15:00:00Z") + 3_600_000).toISOString());
          throw new Error("boom from the vendor");
        }
        return { text: "done", sessionId: req.sessionId, usage: { costUsd: st.cost, costSource: "vendor" as const } };
      },
    };
  },
});
// Asks only (no agent runs).
const asker = defineProvider({ kind: "provider", type: "f-ask", title: "Ask", create: () => ({ ask: async () => ({ value: { output: "done", reason: "r" }, model: "m" }) }) });

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

function setup(o: { pin?: string; chains?: Record<string, object[]> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-failover-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
  const r = new Registry();
  for (const m of [tickets, runner, asker]) r.register(m);
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "f-tickets", config: {}, enabled: true });
  const prov = (id: string, name: string, type = "f-ai") => s.putConfig("provider", { id, name, type, config: { name: id }, isDefault: id === "a" });
  prov("a", "Alpha");
  prov("b", "Beta");
  prov("c", "Gamma", "f-ask");
  if (o.chains) s.setSetting("models.routing", o.chains);
  // One step per ticket: an agent build, or (useRun off) an AI triage. `pin` is the step's model setting.
  const step = st.useRun
    ? { id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Make the thing.", ...(o.pin ? { model: o.pin } : {}) }
    : { id: "build", name: "Build", kind: "decision", method: "ai", prompt: "step", outputs: ["done"], ...(o.pin ? { model: o.pin } : {}) };
  s.putConfig("pipeline", {
    id: "p",
    name: "Docs",
    running: true,
    retries: [60, 600],
    triggers: [{ id: "in", kind: "connector", connector: "tickets", intervalSec: 60 }],
    steps: [step],
    edges: [{ from: "in", to: "build" }],
  } as never);
  const settle = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await e.idle();
    }
  };
  const pause = (id: string, ms = 3_600_000) => s.setSetting(`provider.paused.${id}`, clock.now + ms);
  const cmd = async (name: string, args: object = {}) => {
    const res = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  const calls = (id: number) => s.aiCalls(id) as any[];
  // The item's one branch: where a hold or retry shows (attempts, reason, not_before).
  const br = (id: number) => e.runs.branches(id)[0]!;
  return { e, s, clock, settle, pause, cmd, calls, br };
}

describe("standing in for a held account", () => {
  it("a pinned step's paused provider falls back to the job's chain, and the call is marked", async () => {
    const { s, settle, pause, calls, cmd } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b" }] } });
    pause("a");
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("done");
    expect(st.runs.map((r) => r.provider)).toEqual(["b"]);
    const run = calls(w.id).find((c) => c.kind === "run");
    expect(run).toMatchObject({ provider: "b", failover_from: "a" });
    expect(run.reason).toMatch(/Beta, failing over because Alpha is paused/);
    const lim = await cmd("limits.list");
    expect(lim.find((r: any) => r.name === "Alpha").detail).toMatch(/fails over to Beta/);
    const u = await cmd("usage.summary", { from: 0, to: Date.parse("2027-01-01"), by: "failover" });
    expect(u.breakdown.map((b: any) => b.key)).toContain("failover for a");
  });

  it("no other step: the step waits without a retry", async () => {
    const { s, settle, pause, br } = setup({ pin: "a" });
    pause("a");
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("running");
    expect(br(w.id).attempts).toBe(0);
    expect(st.runs).toEqual([]);
  });

  it("a two-provider cycle ends in a hold", async () => {
    const { s, settle, pause, br } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b" }] } });
    pause("a");
    pause("b", 7_200_000);
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("running");
    expect(br(w.id).attempts).toBe(0);
    expect(br(w.id).reason).toMatch(/Alpha is paused; Beta is paused/);
  });

  it("several held steps: the next free one stands in for the first", async () => {
    st.useRun = false;
    const { s, settle, pause, calls } = setup({ pin: "a", chains: { understand: [{ provider: "a" }, { provider: "b" }, { provider: "c" }] } });
    pause("a");
    pause("b");
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("done");
    expect(calls(w.id).find((c) => c.task === "understand")).toMatchObject({ provider: "c", failover_from: "a" });
  });

  it("a target that can't do agent runs is skipped and the step holds", async () => {
    const { s, settle, pause, br } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "c" }] } });
    pause("a");
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("running");
    expect(br(w.id).attempts).toBe(0);
    expect(br(w.id).reason).toMatch(/Gamma can't do agent runs/);
  });

  it("another job's chain doesn't apply", async () => {
    const { s, settle, pause } = setup({ pin: "a", chains: { understand: [{ provider: "a" }, { provider: "b" }] } });
    pause("a");
    st.tickets = [one()];
    await settle();
    expect(s.listWork()[0]!.stage).toBe("running");
    expect(st.runs).toEqual([]);
  });

  it("the daily cost guard stops failing over once today's failover spend reaches it", async () => {
    const { s, settle, pause, clock, br } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b", maxDailyUsd: 1.5 }] } });
    pause("a");
    st.tickets = [one("T1")];
    await settle();
    expect(s.listWork()[0]!.stage).toBe("done"); // $1 spent on b for a
    s.recordAi({ kind: "ask", provider: "b", durationMs: 1, ok: true, usage: { costUsd: 1, costSource: "vendor" }, failoverFrom: "a" });
    st.tickets = [one("T1"), one("T2")];
    clock.now += 61_000;
    await settle();
    const t2 = s.listWork().find((x) => x.origin_ref === "T2")!;
    expect(t2.stage).toBe("running");
    expect(br(t2.id).reason).toMatch(/failover to Beta has used today's \$1\.50/);
  });

  it("a provider can't fail over to itself", () => {
    expect(ProviderConfig.safeParse({ id: "a", name: "A", type: "x", failover: [{ to: "a" }] }).success).toBe(false);
  });

  it("a plain error from the stand-in uses a retry and keeps its message", async () => {
    const { s, settle, pause, br } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b" }] } });
    pause("a");
    st.fail.b = "boom";
    st.tickets = [one()];
    await settle(3);
    const w = s.listWork()[0]!;
    expect(br(w.id).attempts).toBe(1);
    expect(br(w.id).reason).toMatch(/boom from the vendor/);
  });

  it("a plain error isn't mistaken for a hold while the step's provider is over budget", async () => {
    const { e, s, settle, br } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b" }] } });
    s.recordAi({ kind: "ask", provider: "a", durationMs: 1, ok: true, usage: { costUsd: 5, costSource: "vendor" } });
    e.ai.budgets.set([{ id: "alpha", scope: "provider", target: "a", period: "day", limitUsd: 5 }]);
    st.fail.b = "boom";
    st.tickets = [one()];
    await settle(3);
    const w = s.listWork()[0]!;
    expect(br(w.id).attempts).toBe(1);
    expect(br(w.id).reason).toMatch(/boom from the vendor/);
  });
});

describe("sessions on failover", () => {
  it("a limit mid-run: retried soon on the stand-in, as a new session with a handoff", async () => {
    const { s, settle, clock, br } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b" }] } });
    st.fail.a = "usage_limit";
    st.tickets = [one()];
    await settle();
    const w = s.listWork()[0]!;
    expect(w.stage).toBe("running");
    expect(br(w.id).attempts).toBe(0);
    expect(br(w.id).not_before).toBeLessThanOrEqual(clock.now + 60_000);
    clock.now += 61_000;
    await settle();
    expect(s.work(w.id)!.stage).toBe("done");
    const [first, second] = st.runs;
    expect(first!.provider).toBe("a");
    expect(second!.provider).toBe("b");
    expect(second!.req.resume).toBe(false);
    expect(second!.req.sessionId).not.toBe(first!.req.sessionId);
    expect(second!.req.prompt).toMatch(/another AI session \(on Alpha\)/);
    expect(second!.req.prompt).toMatch(/Ticket T1/);
    expect(second!.req.prompt).toMatch(/a edited main\.ts/);
    expect(second!.req.prompt).toMatch(/untrusted/);
    expect(path.basename(second!.req.transcriptPath)).toBe(`${second!.req.sessionId}.jsonl`);
    expect(s.timeline(w.id).map((t: any) => t.text).join("\n")).toMatch(/Continued on Beta because Alpha hit its usage limit/);
  });

  it("the same session scope resumes the same session", async () => {
    const { s, settle, clock } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b" }] } });
    st.scope = { a: "shared", b: "shared" };
    st.fail.a = "usage_limit";
    st.tickets = [one()];
    await settle();
    clock.now += 61_000;
    await settle();
    const [first, second] = st.runs;
    expect(second!.provider).toBe("b");
    expect(second!.req.resume).toBe(true);
    expect(second!.req.sessionId).toBe(first!.req.sessionId);
    expect(s.timeline(s.listWork()[0]!.id).map((t: any) => t.text).join("\n")).not.toMatch(/Continued on/);
  });

  it("switchBack: a session on the stand-in goes back once the original is free; off, it stays", async () => {
    for (const switchBack of [true, false]) {
      st = { tickets: [], runs: [], asks: [], fail: {}, scope: {}, cost: 1, useRun: true };
      const { s, settle, clock, pause } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b", switchBack }] } });
      st.fail.a = "usage_limit";
      st.tickets = [one()];
      await settle();
      clock.now += 61_000;
      // The stand-in fails too, plainly, so the step runs again (resuming its session) after a retry delay.
      st.fail.b = "boom";
      await settle();
      expect(st.runs.map((r) => r.provider)).toEqual(["a", "b"]);
      pause("a", -1); // a is free again
      s.setSetting("provider.paused.a", null);
      clock.now += 61_000;
      if (!switchBack) st.fail.b = "boom"; // once more, to see it still stays
      await settle();
      const third = st.runs[2]!;
      expect(third.provider).toBe(switchBack ? "a" : "b");
      expect(third.req.resume).toBe(!switchBack);
      if (switchBack) expect(third.req.prompt).toMatch(/Alpha is available again/);
      else {
        clock.now += 700_000;
        await settle();
        const w = s.listWork()[0]!;
        const fourth = st.runs[3]!;
        expect(fourth.provider).toBe("b");
        expect(fourth.req.resume).toBe(true);
        expect(fourth.req.sessionId).toBe(third.req.sessionId);
        expect(s.db.prepare("SELECT COUNT(*) AS n FROM ai_calls WHERE kind = 'run' AND provider = 'b' AND failover_from IS NULL").get()).toMatchObject({ n: 0 });
      }
    }
  });

  it("a handoff that fails before its session starts is handed off again, not resumed", async () => {
    const { settle, clock } = setup({ pin: "a", chains: { build: [{ provider: "a" }, { provider: "b" }] } });
    st.fail.a = "usage_limit";
    st.tickets = [one()];
    await settle();
    clock.now += 61_000;
    st.fail.b = "early";
    await settle();
    clock.now += 61_000;
    await settle();
    const [, second, third] = st.runs;
    expect(second!.provider).toBe("b");
    expect(third!.provider).toBe("b");
    expect(third!.req.resume).toBe(false);
    expect(third!.req.prompt).toMatch(/another AI session \(on Alpha\)/);
  });
});

describe("the usage-limit mark", () => {
  const limited = (cmd: (n: string, a?: object) => Promise<any>) => cmd("provider.limits").then((r: any) => r.a.windows.filter((w: any) => w.state === "limited"));

  it("goes when the pause is lifted, so the account no longer shows as paused", async () => {
    const { settle, cmd } = setup({ pin: "a" });
    st.fail.a = "usage_limit";
    st.tickets = [one()];
    await settle();
    const before = await cmd("provider.limits");
    expect(before.a.pausedUntil).toBeTruthy();
    expect(await limited(cmd)).toHaveLength(1);
    await cmd("provider.clear-pause", { name: "a" });
    const after = await cmd("provider.limits");
    expect(after.a.pausedUntil).toBeUndefined();
    expect(await limited(cmd)).toHaveLength(0);
  });

  it("goes when a call to the account works again", async () => {
    const { e, s, settle, cmd } = setup({ pin: "a" });
    st.fail.a = "usage_limit";
    st.tickets = [one()];
    await settle();
    expect(await limited(cmd)).toHaveLength(1);
    // The vendor lifted the limit early, and the pause was cleared without the mark (an older version).
    s.setSetting("provider.paused.a", null);
    await e.ai.ask("a", { prompt: "hi", schema: (z) => z.object({ output: z.string(), reason: z.string() }) }, {});
    expect(await limited(cmd)).toHaveLength(0);
  });
});
