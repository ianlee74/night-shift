import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { defineConnector, defineProvider, type IntakeItem, type Usage } from "../src/sdk/index.js";

/** A budget reached mid-run stops the run at once; the work waits and resumes the same session. */

let st: {
  tickets: IntakeItem[];
  steps: number[];
  source: Usage["costSource"];
  hang: boolean;
  runs: { sessionId: string; resume: boolean }[];
};
beforeEach(() => {
  st = { tickets: [{ ref: "T1", title: "One", body: "b", version: "1" }], steps: [], source: "vendor", hang: false, runs: [] };
});
const aborted = () => Object.assign(new Error("The run was stopped."), { code: "aborted" });

const tickets = defineConnector({
  kind: "connector",
  type: "x-tickets",
  title: "Tickets",
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: st.tickets, cursor: null }) } }),
});
const provider = defineProvider({
  kind: "provider",
  type: "x-ai",
  title: "AI",
  create: () => ({
    ask: async () => ({ value: {}, usage: { costSource: "vendor" as const, costUsd: 0 } }),
    run: async (req) => {
      st.runs.push({ sessionId: req.sessionId, resume: req.resume });
      let used = 0;
      for (const n of st.steps) {
        used = n;
        req.onEvent({ type: "usage", usage: { inputTokens: n, costSource: st.source } });
        await new Promise((r) => setTimeout(r, 1));
        if (req.signal.aborted) throw aborted();
      }
      if (st.hang)
        await new Promise((_r, rej) => {
          if (req.signal.aborted) rej(aborted());
          req.signal.addEventListener("abort", () => rej(aborted()));
        });
      return { text: "ok", model: "m", usage: { inputTokens: used, costSource: st.source } };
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-bstop-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 11, 2, 10, 0, 0).getTime() };
  const r = new Registry();
  for (const m of [tickets, provider]) r.register(m);
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "x-tickets", config: {}, enabled: true });
  s.putConfig("provider", { id: "a", name: "Alpha", type: "x-ai", config: {}, isDefault: true });
  // $1 per input token, so a run's usage reads as dollars.
  e.ai.setPrice("a", "m", { input: 1_000_000, output: 0 });
  s.setSetting("models.routing", { default: [{ provider: "a", model: "m" }] });
  // Tickets come in and an agent build works on each.
  s.putConfig("pipeline", {
    id: "p",
    name: "Docs",
    running: true,
    retries: [60, 600],
    triggers: [{ id: "in", kind: "connector", connector: "tickets", intervalSec: 60 }],
    steps: [{ id: "build", name: "Build", kind: "build", mode: "agent", prompt: "build it" }],
    edges: [{ from: "in", to: "build" }],
  } as never);
  const settle = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await e.idle();
    }
  };
  const item = () => s.listWork()[0]!;
  const spent = () => s.spend({ from: 0 }).usd;
  const branch = (id: number) => e.runs.branches(id)[0]!;
  return { e, s, clock, settle, item, spent, branch };
}

describe("budgets stop running work", () => {
  it("a pipeline budget reached by a run's own usage stops it; raising it resumes the same session", async () => {
    const { e, s, clock, settle, item, spent, branch } = setup();
    e.ai.budgets.set([{ id: "pb", scope: "pipeline", target: "p", period: "day", limitUsd: 5 }]);
    st.steps = [2, 4, 8, 16];
    await settle();
    const w = item();
    expect(st.runs).toHaveLength(1);
    expect(s.timeline(w.id).at(-1)).toMatchObject({ kind: "hold" });
    expect(s.timeline(w.id).at(-1)!.text).toMatch(/budget/);
    expect(branch(w.id).attempts).toBe(0); // a hold uses no retry
    expect(branch(w.id).status).toBe("ready");
    expect(spent()).toBe(8); // what the run used before it stopped still counts
    expect(s.work(w.id)!.stage).toBe("running");

    e.ai.budgets.set([{ id: "pb", scope: "pipeline", target: "p", period: "day", limitUsd: 100 }]);
    st.steps = [1];
    clock.now += 6 * 60_000;
    await settle();
    expect(st.runs).toHaveLength(2);
    expect(st.runs[1]).toEqual({ sessionId: st.runs[0]!.sessionId, resume: true });
    expect(s.work(w.id)!.stage).toBe("done");
  });

  it("spend recorded elsewhere stops a provider's run on the next tick", async () => {
    const { e, s, item } = setup();
    e.ai.budgets.set([{ id: "ab", scope: "provider", target: "a", period: "day", limitUsd: 5 }]);
    st.steps = [1];
    st.hang = true;
    for (let i = 0; i < 50 && !st.runs.length; i++) {
      e.tick();
      await new Promise((r) => setTimeout(r, 5));
    }
    expect(st.runs).toHaveLength(1);
    s.recordAi({ kind: "ask", provider: "a", model: "m", task: "quick", reason: "", durationMs: 1, ok: true, usage: { costUsd: 10, costSource: "vendor" } });
    e.tick();
    await e.idle();
    const w = item();
    expect(s.timeline(w.id).at(-1)).toMatchObject({ kind: "hold" });
    expect(s.timeline(w.id).at(-1)!.text).toMatch(/Alpha's daily budget/);
  });

  it("subscription usage doesn't count against a budget that leaves it out", async () => {
    const { e, s, settle, item } = setup();
    e.ai.budgets.set([{ id: "app", scope: "app", period: "day", limitUsd: 5 }]);
    st.source = "api-equivalent";
    st.steps = [8, 9];
    await settle();
    expect(st.runs).toHaveLength(1);
    expect(s.timeline(item().id).some((t) => t.kind === "hold")).toBe(false);
  });
});
