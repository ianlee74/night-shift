import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { NotifyRule, PipelineConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { flowGraph } from "../src/host/flow.js";
import { defineConnector, defineProvider, defineWorker } from "../src/sdk/index.js";

/**
 * Notices set on one step of a pipeline (a rule's `worker` and `from`), and the Flow page's list of
 * work a running pipeline holds because a worker is Manual or off.
 */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const st = { items: [] as { ref: string; title: string }[], sent: [] as string[], checks: 0 };

const inbox = defineConnector({
  kind: "connector",
  type: "inbox",
  title: "Inbox",
  create: () => ({
    tools: () => [{ name: "send", access: "write", description: "send", input: (z) => z.object({ text: z.string() }).passthrough() }],
    call: async (_t, input) => void st.sent.push((input as { text: string }).text),
    intake: { poll: async () => ({ items: st.items, cursor: null }) },
  }),
});
const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });
const triage = defineWorker({
  kind: "worker",
  name: "t",
  title: "T",
  role: "triage",
  triage: async (work) => (work.title.includes("spam") ? { kind: "close", reason: "spam" } : { kind: "ready", type: work.title.startsWith("b:") ? "b" : "a", description: work.title }),
});
const builder = defineWorker({
  kind: "worker",
  name: "b",
  title: "B",
  role: "builder",
  build: async (work) => {
    if (work.title.includes("ask")) return { kind: "needs_you", question: "Which one?" };
    if (work.title.includes("boom")) throw new Error("build broke");
    return { kind: "done", result: { kind: "doc", data: {} } };
  },
});
const outlet = defineWorker({ kind: "worker", name: "o", title: "O", role: "outlet", deliver: async () => ({ kind: "done", outcome: "delivered" }) });
const monitor = defineWorker({
  kind: "worker",
  name: "m",
  title: "M",
  role: "monitor",
  check: async () => (++st.checks === 1 ? { kind: "rework", reason: "changes requested" } : { kind: "done", outcome: "merged" }),
});

function engine(notify: unknown[], opts: { b1Automation?: boolean } = {}) {
  st.items = [];
  st.sent = [];
  st.checks = 0;
  const r = new Registry();
  for (const m of [inbox, provider, triage, builder, outlet, monitor]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-step-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  let now = Date.now();
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => now });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  const worker = (id: string, role: "triage" | "builder" | "outlet" | "monitor", module: string, extra: object = {}) =>
    s.putConfig("worker", { id, name: id.toUpperCase(), role, module, config: {}, grants: [], accepts: [], automation: true, enabled: true, cap: 5, priority: 0, intervalSec: 60, ...extra });
  s.putConfig("connector", { id: "in", name: "Inbox", type: "inbox", config: {}, enabled: true });
  s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
  worker("t", "triage", "t");
  worker("b1", "builder", "b", { automation: opts.b1Automation ?? true });
  worker("b2", "builder", "b");
  worker("o", "outlet", "o");
  worker("m", "monitor", "m");
  s.putConfig(
    "pipeline",
    PipelineConfig.parse({
      id: "pl",
      name: "Inbox",
      automation: true,
      intake: [{ connector: "in", query: {}, intervalSec: 60 }],
      triage: "t",
      routes: [
        { type: "a", builder: "b1", outlet: "o", monitor: "m" },
        { type: "b", builder: "b2" },
      ],
      retries: [],
      notify,
    }),
  );
  const settle = async () => {
    for (let i = 0; i < 8; i++) {
      e.tick();
      await e.idle();
      now += 61_000; // past a monitor's wait between checks
    }
  };
  return { e, s, settle };
}

const to = (text: string, rule: object) => ({ connector: "in", tool: "send", input: { text }, ...rule });

describe("notices on one step", () => {
  it("keeps old rules valid: no worker, no from", () => {
    const r = NotifyRule.parse({ on: ["done"], connector: "in" });
    expect(r.worker).toBeUndefined();
    expect(r.from).toBeUndefined();
    expect(() => NotifyRule.parse({ on: ["done"], connector: "in", from: [] })).toThrow();
  });

  it("sends a step's notice only when it happens at that worker's step", async () => {
    const { s, settle } = engine([
      to("b1 asks: {{title}}", { on: ["needs_you"], worker: "b1" }),
      to("b2 asks: {{title}}", { on: ["needs_you"], worker: "b2" }),
      to("b2 failed: {{title}}", { on: ["failed"], worker: "b2" }),
      to("b1 failed: {{title}}", { on: ["failed"], worker: "b1" }),
      to("triage closed: {{title}}", { on: ["done"], worker: "t" }),
      to("any failure: {{title}}", { on: ["failed"] }),
    ]);
    st.items = [
      { ref: "1", title: "a: ask me" },
      { ref: "2", title: "b: boom" },
      { ref: "3", title: "spam" },
    ];
    await settle();
    expect(s.listWork().map((w) => w.stage).sort()).toEqual(["done", "failed", "needs_you"]);
    expect([...st.sent].sort()).toEqual(["any failure: b: boom", "b1 asks: a: ask me", "b2 failed: b: boom", "triage closed: spam"]);
  });

  it("tells a delivered item from a closed one, and work a monitor sent back, by the stage it came from", async () => {
    const { s, settle } = engine([
      to("delivered: {{title}}", { on: ["monitoring"], worker: "o" }),
      to("followed up: {{title}}", { on: ["done"], worker: "m" }),
      to("closed by triage: {{title}}", { on: ["done"], worker: "t" }),
      { on: ["building"], from: ["monitoring"], worker: "m", connector: "in", tool: "send" },
    ]);
    st.items = [{ ref: "1", title: "a: write it" }];
    await settle();
    const [w] = s.listWork();
    expect(w!.stage).toBe("done");
    // Routed to the builder twice (the first time from ready): only the monitor's send-back says so.
    expect(st.sent).toEqual([
      "delivered: a: write it",
      `↩ Inbox: #${w!.id} a: write it was sent back for changes. `,
      "delivered: a: write it",
      "followed up: a: write it",
    ]);
  });
});

describe("flow graph: held work", () => {
  it("lists the items a running pipeline holds for a Manual worker, and counts per pipeline", async () => {
    const { e, s, settle } = engine([], { b1Automation: false });
    st.items = [
      { ref: "1", title: "a: one" },
      { ref: "2", title: "a: two" },
      { ref: "3", title: "b: other" },
    ];
    await settle();
    const g = flowGraph(e);
    const ids = s.listWork().filter((w) => w.stage === "waiting").map((w) => w.id).sort();
    expect(ids).toHaveLength(2);
    expect(g.held).toEqual([{ pipeline: "pl", worker: "b1", name: "B1", role: "builder", why: "manual", items: expect.arrayContaining(ids) }]);
    expect(g.byPipeline.pl!["builder:b2"]).toMatchObject({ done24h: 1 });
    expect(g.byPipeline.pl!["triage:t"]).toMatchObject({ waiting: 2 });

    // Started by hand, they're no longer held (the monitor is done at its first check here).
    st.checks = 1;
    for (const id of ids) e.startNow(id);
    await settle();
    expect(flowGraph(e).held).toEqual([]);
    // A stopped pipeline holds nothing back by a worker: it's the pipeline that's stopped.
    s.putConfig("worker", { ...s.getConfig("worker", "o")!, automation: false });
    s.putConfig("pipeline", { ...s.getConfig("pipeline", "pl")!, automation: false });
    expect(flowGraph(e).held).toEqual([]);
  });
});
