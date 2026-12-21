import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { ProjectConfig } from "../src/core/config.js";
import { defineConnector, defineProvider } from "../src/sdk/index.js";

/** Pause drains a pipeline: its items finish, nothing new comes in. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const st = { sent: [] as string[], refs: ["one", "two"], gate: null as Promise<void> | null };

const acct = defineConnector({
  kind: "connector",
  type: "acct",
  title: "Account",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [{ name: "send", access: "write", description: "send", input: (z) => z.object({ text: z.string() }) }],
    call: async (_tool, input) => void st.sent.push((input as { text: string }).text),
    intake: {
      poll: async () => {
        const items = st.refs.map((p) => ({ ref: p, title: `from ${p}` }));
        if (st.gate) await st.gate;
        return { items, cursor: String(items.length) };
      },
    },
  }),
});
const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });

function setup(o: { pauseBeforeB?: boolean } = {}) {
  st.sent = [];
  st.refs = ["one", "two"];
  st.gate = null;
  const r = new Registry();
  for (const m of [acct, provider]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-drain-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  let now = Date.now();
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => now });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  s.putConfig("connector", { id: "acct", name: "Account", type: "acct", config: {}, enabled: true });
  s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
  s.putConfig("project", ProjectConfig.parse({ id: "web", name: "Website" }));
  s.putConfig(
    "pipeline",
    PipelineConfig.parse({
      id: "pw",
      name: "pw",
      running: true,
      retries: [],
      project: "web",
      triggers: [{ id: "in", kind: "connector", connector: "acct", intervalSec: 60 }],
      steps: [
        { id: "a", name: "A", kind: "action", connector: "acct", tool: "send", input: { text: "a: {{title}}" } },
        { id: "b", name: "B", kind: "action", connector: "acct", tool: "send", input: { text: "b: {{title}}" }, ...(o.pauseBeforeB ? { pauseBefore: true } : {}) },
      ],
      edges: [{ from: "in", to: "a" }, { from: "a", to: "b" }],
    }),
  );
  const settle = async (n = 6) => {
    for (let i = 0; i < n; i++) {
      e.tick();
      await e.idle();
      now += 61_000;
    }
  };
  const titles = () => s.listWork().filter((w) => w.pipeline === "pw").map((w) => w.title).sort();
  return { e, s, settle, titles, advance: () => (now += 61_000) };
}

const sentB = () => st.sent.filter((x) => x.startsWith("b:")).sort();

describe("pausing one pipeline drains it", () => {
  it("lets taken-in items run to the end, takes in nothing new, and takes it after Resume", async () => {
    const { e, s, settle, titles } = setup();
    e.tick();
    // Taken in, with step a under way or done; b not yet.
    await e.idle();
    e.setPipelinePaused("pw", true);
    st.refs = ["one", "two", "three"];
    await settle();
    expect(titles()).toEqual(["from one", "from two"]);
    expect(s.listWork().every((w) => w.stage === "done")).toBe(true);
    expect(sentB()).toEqual(["b: from one", "b: from two"]);
    e.setPipelinePaused("pw", false);
    await settle();
    expect(titles()).toEqual(["from one", "from three", "from two"]);
  });

  it("refuses Check now and Run again, and Cancel and run again changes nothing", async () => {
    const { e, s, settle } = setup();
    await settle();
    const id = s.listWork()[0]!.id;
    expect(s.work(id)!.stage).toBe("done");
    const before = s.listWork().length;
    e.setPipelinePaused("pw", true);
    await expect(e.checkTrigger("pw", "in")).rejects.toThrow(/This pipeline is paused/);
    await expect(e.checkNow("pw")).rejects.toThrow(/This pipeline is paused/);
    expect(s.listWork().length).toBe(before);
    expect(() => e.runAgain(id)).toThrow(/This pipeline is paused/);
    expect(() => e.cancel(id, { again: true })).toThrow();
    expect(s.work(id)!.stage).toBe("done");
  });

  it("Cancel and undo works on a live item while paused, and another pipeline then takes its source", async () => {
    const { e, s, settle } = setup({ pauseBeforeB: true });
    await settle(3);
    const w = s.listWork().find((x) => x.title === "from one")!;
    expect(w.stage).not.toBe("done");
    e.setPipelinePaused("pw", true);
    expect(() => e.cancel(w.id, { again: true })).toThrow(/This pipeline is paused/);
    expect(s.work(w.id)!.stage).not.toBe("cancelled");
    e.cancel(w.id);
    await e.idle();
    expect(s.work(w.id)!.stage).toBe("cancelled");
    s.putConfig(
      "pipeline",
      PipelineConfig.parse({
        id: "pb",
        name: "pb",
        running: true,
        retries: [],
        project: "web",
        triggers: [{ id: "in", kind: "connector", connector: "acct", intervalSec: 60 }],
        steps: [{ id: "a", name: "A", kind: "action", connector: "acct", tool: "send", input: { text: "pb: {{title}}" } }],
        edges: [{ from: "in", to: "a" }],
      }),
    );
    await settle(3);
    expect(s.listWork().some((x) => x.pipeline === "pb" && x.title === "from one")).toBe(true);
    // Resumed, the paused pipeline doesn't take the cancelled source in again.
    e.setPipelinePaused("pw", false);
    await settle(3);
    expect(s.listWork().filter((x) => x.pipeline === "pw" && x.title === "from one").length).toBe(1);
  });

  for (const how of ["all", "project"] as const) {
    it(`Pause all / a project's pause still holds steps (${how})`, async () => {
      const { e, s, settle } = setup();
      for (let i = 0; i < 2; i++) (e.tick(), await e.idle());
      expect(st.sent.filter((x) => x.startsWith("a:")).length).toBeGreaterThan(0);
      if (how === "all") e.setPaused(true);
      else e.setProjectPaused("web", true);
      await settle();
      expect(sentB()).toEqual([]);
      expect(s.listWork().every((w) => w.stage === "running")).toBe(true);
    });
  }

  it("a focus on other pipelines wins over the pipeline's pause", async () => {
    const { e, s, settle } = setup();
    for (let i = 0; i < 2; i++) (e.tick(), await e.idle());
    e.setPipelinePaused("pw", true);
    e.setFocus(["other"]);
    await settle();
    expect(sentB()).toEqual([]);
    e.setFocus(null);
    await settle();
    expect(s.listWork().every((w) => w.stage === "done")).toBe(true);
  });

  it("Pause before still stops an item in a paused pipeline", async () => {
    const { e, s, settle } = setup({ pauseBeforeB: true });
    for (let i = 0; i < 2; i++) (e.tick(), await e.idle());
    e.setPipelinePaused("pw", true);
    await settle();
    expect(sentB()).toEqual([]);
    const bs = s.listWork().flatMap((w) => e.runs.branches(w.id)).filter((b) => b.step === "b");
    expect(bs.length).toBeGreaterThan(0);
    expect(bs.every((b) => b.status === "paused")).toBe(true);
    e.release({ pipeline: "pw", step: "b" });
    await settle();
    expect(sentB().length).toBe(2);
  });

  it("a test item made in a paused pipeline runs and stops before each action", async () => {
    const { e, s, settle } = setup();
    e.setPipelinePaused("pw", true);
    const id = e.testItem("pw", undefined, { title: "t" });
    await settle();
    let b = e.runs.branches(id)[0]!;
    expect([b.status, b.reason]).toEqual(["paused", "Paused before A (a test item)."]);
    e.release({ branch: b.id });
    await settle();
    expect(st.sent).toContain("a: [test] t");
    b = e.runs.branches(id).at(-1)!;
    expect(b.status).toBe("paused");
    e.release({ branch: b.id });
    await settle();
    expect(s.work(id)!.stage).toBe("done");
  });

  it("a check under way when paused takes nothing and keeps its cursor", async () => {
    const { e, s, advance } = setup();
    let open!: () => void;
    st.gate = new Promise<void>((r) => (open = r));
    advance();
    e.tick();
    // The poll is waiting; pause now.
    await new Promise((r) => setTimeout(r, 10));
    e.setPipelinePaused("pw", true);
    open();
    await e.idle();
    expect(s.listWork().filter((w) => w.pipeline === "pw")).toEqual([]);
    expect(e.runs.triggerState("pw", "in").cursor).toBeNull();
  });
});
