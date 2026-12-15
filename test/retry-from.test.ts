import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import type { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { defineConnector, defineProvider, type AskRequest, type IntakeItem } from "../src/sdk/index.js";

/** Retry from a step: the same item carries on from a step it picks, on the pipeline as it is now. */

let st: { msgs: IntakeItem[]; ai: (req: AskRequest) => unknown };
beforeEach(() => {
  st = { msgs: [], ai: () => ({ output: "a", reason: "" }) };
});

const slack = defineConnector({
  kind: "connector",
  type: "fake-slack",
  title: "Fake Slack",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [],
    call: async () => ({}),
    intake: { poll: async () => ({ items: st.msgs, cursor: null }) },
  }),
});

const ai = defineProvider({
  kind: "provider",
  type: "fake-ai",
  title: "Fake AI",
  create: () => ({
    run: async (req) => ({ text: "built", sessionId: req.sessionId, usage: { costUsd: 0.01, costSource: "vendor" } }),
    ask: async (req) => {
      const value = st.ai(req);
      if (value instanceof Error) throw value;
      return { value, model: "fake-1", usage: { inputTokens: 1, outputTokens: 1, costUsd: 0.001, costSource: "vendor" } };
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

const STEPS = [
  { id: "first", name: "First", kind: "decision", method: "rule", rules: [{ if: "false", then: "go" }], else: "go" },
  { id: "mid", name: "Mid", kind: "decision", method: "ai", prompt: "Decide {{body}}", outputs: ["a"] },
  { id: "last", name: "Last", kind: "decision", method: "rule", rules: [{ if: "false", then: "fin" }], else: "fin" },
];
const EDGES = [
  { from: "in", to: "first" },
  { from: "first", output: "go", to: "mid" },
  { from: "mid", output: "a", to: "last" },
];

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-retry-from-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  const reg = new Registry();
  for (const m of [slack, ai]) reg.register(m);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "slack", name: "Slack", type: "fake-slack", config: {}, enabled: true });
  s.putConfig("provider", { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true });
  const put = (steps: unknown[] = STEPS, edges: unknown[] = EDGES) =>
    s.putConfig("pipeline", { id: "p", name: "Test", running: true, retries: [], triggers: [{ id: "in", kind: "connector", connector: "slack", intervalSec: 60 }], steps, edges } as unknown as PipelineConfig);
  put();
  const settle = async (rounds = 10) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await e.idle();
    }
  };
  const item = () => s.listWork({ limit: 50 })[0]!;
  const steps = (id: number) => e.runs.stepRuns(id).map((r) => `${r.step}:${r.status}`);
  /** An item that failed at "mid": the AI errors, and the owner stops the branch. */
  const failed = async () => {
    st.ai = () => new Error("model exploded");
    st.msgs = [{ ref: "1", title: "One", body: "x", version: "1", data: {} }];
    await settle();
    clock.now += 61_000;
    await settle();
    expect(item().stage).toBe("needs_you");
    return item().id;
  };
  const stop = (id: number) => {
    const n = s.listNeeds({ open: true }).find((x) => x.work_id === id)!;
    e.answer(n.id, { choice: "Stop branch" });
  };
  return { e, s, clock, put, settle, item, steps, failed, stop };
}

describe("retry from a step", () => {
  it("same step: carries a failed item on with the new version, reusing its branch", async () => {
    const t = setup();
    const id = await t.failed();
    t.stop(id);
    expect(t.item().stage).toBe("failed");
    const before = t.e.runs.branches(id);
    const v1 = t.item().graph_version!;
    t.put(STEPS.map((x) => (x.id === "last" ? { ...x, else: "fin2" } : x)));
    st.ai = () => ({ output: "a", reason: "" });
    const r = t.e.retryFrom(id, { step: "mid" });
    expect(r.version).toBe(v1 + 1);
    expect(t.item().graph_version).toBe(v1 + 1);
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(t.e.runs.branches(id).find((b) => b.step === "mid")!.id).toBe(before.find((b) => b.step === "mid")!.id);
    expect(t.steps(id).filter((s) => s.startsWith("first"))).toHaveLength(1);
    expect(t.e.runs.stepRuns(id).at(-1)).toMatchObject({ step: "last", output: "fin2", graph_version: v1 + 1 });
  });

  it("pinned: keeps the version it started with", async () => {
    const t = setup();
    const id = await t.failed();
    t.stop(id);
    const v1 = t.item().graph_version!;
    t.put(STEPS.map((x) => (x.id === "last" ? { ...x, else: "fin2" } : x)));
    st.ai = () => ({ output: "a", reason: "" });
    expect(t.e.retryFrom(id, { step: "mid", version: "pinned" }).version).toBe(v1);
    await t.settle();
    expect(t.item().graph_version).toBe(v1);
    expect(t.item().stage).toBe("done");
    expect(t.e.runs.stepRuns(id).at(-1)).toMatchObject({ step: "last", output: "fin" });
  });

  it("needs you: its question is withdrawn and the branch is reused", async () => {
    const t = setup();
    const id = await t.failed();
    const branch = t.e.runs.liveBranches(id)[0]!;
    st.ai = () => ({ output: "a", reason: "" });
    t.e.retryFrom(id, { step: "mid" });
    expect(t.s.listNeeds({ open: true }).filter((n) => n.work_id === id)).toHaveLength(0);
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(t.e.runs.branches(id).filter((b) => b.step === "mid").map((b) => b.id)).toEqual([branch.id]);
  });

  it("an earlier step: the old branches are cancelled and one new branch starts from it", async () => {
    const t = setup();
    const id = await t.failed();
    t.stop(id);
    const visits = t.e.runs.visits(t.item()).first!;
    st.ai = () => ({ output: "a", reason: "" });
    t.e.retryFrom(id, { step: "first", note: "again" });
    const bs = t.e.runs.branches(id);
    expect(bs.filter((b) => b.status === "cancelled")).not.toHaveLength(0);
    expect(bs.filter((b) => b.via === "retry:")).toHaveLength(1);
    expect(t.e.runs.visits(t.item()).first).toBe(visits + 1);
    await t.settle();
    expect(t.item().stage).toBe("done");
    expect(t.steps(id).filter((s) => s.startsWith("first"))).toHaveLength(2);
  });

  it("refuses a Join, an unknown step, and a done item", async () => {
    const t = setup();
    st.msgs = [{ ref: "1", title: "One", body: "x", version: "1", data: {} }];
    await t.settle();
    const id = t.item().id;
    expect(t.item().stage).toBe("done");
    expect(() => t.e.retryFrom(id, { step: "mid" })).toThrow(/Run again/);

    const u = setup();
    const uid = await u.failed();
    expect(() => u.e.retryFrom(uid, { step: "nope" })).toThrow(/no step/);
    // A current pipeline with problems is refused (a step that points nowhere is an error); the pinned version still works.
    u.put([...STEPS], [...EDGES, { from: "ghost", to: "last" }]);
    expect(() => u.e.retryFrom(uid, { step: "mid" })).toThrow(/problems to fix/);
    expect(() => u.e.retryFrom(uid, { step: "mid", version: "pinned" })).not.toThrow();
  });

  it("retry points: where it stopped, visited steps first, warnings for a step the pipeline lost", async () => {
    const t = setup();
    const id = await t.failed();
    t.stop(id);
    t.put(STEPS.filter((x) => x.id !== "first").map((x) => x), EDGES.filter((x) => x.to !== "first").concat([{ from: "in", to: "mid" }] as never));
    const p = t.e.retryPoints(id);
    expect(p.at).toEqual(["mid"]);
    expect(p.steps.map((s) => s.id).slice(0, 2)).toEqual(["mid", "first"]);
    expect(p.steps.find((s) => s.id === "first")).toMatchObject({ visited: true, inCurrent: false, inPinned: true });
    expect(p.problems.some((x) => x.level === "warning" && /First/.test(x.message))).toBe(true);
  });
});
