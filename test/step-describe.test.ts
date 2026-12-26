import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { StepDescriber, buildDescribePrompt, describeCommands } from "../src/host/step-describe.js";
import { defineProvider, type AskRequest } from "../src/sdk/index.js";

/** Step descriptions written in the background: only empty ones, never overwritten, never blocking a save. */

const st = {
  asks: [] as AskRequest[],
  answer: (_req: AskRequest): unknown => ({ descriptions: [] }),
  gate: null as Promise<void> | null,
  fail: null as Error | null,
};
const provider = defineProvider({
  kind: "provider",
  type: "sd-ai",
  title: "AI",
  create: () => ({
    ask: async (req) => {
      st.asks.push(req);
      if (st.gate) await st.gate;
      if (st.fail) throw st.fail;
      return { value: st.answer(req), model: "m", usage: { inputTokens: 10, outputTokens: 5, costUsd: 0.001, costSource: "vendor" as const } };
    },
  }),
});

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
let describers: StepDescriber[] = [];
afterEach(() => {
  for (const d of describers) d.stop();
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
  describers = [];
});

const cfg = (steps?: unknown[]) => ({
  id: "inbox",
  name: "Inbox",
  project: "pj",
  running: true,
  triggers: [{ id: "t", kind: "connector", connector: "c" }],
  steps: steps ?? [
    { id: "triage", name: "Triage", kind: "decision", method: "ai", prompt: "Is it a bug?", outputs: ["yes", "no"], input: { token: "TOPSECRETINPUT" }, config: { key: "TOPSECRETCONFIG" } },
    { id: "ask", name: "Ask", kind: "ask", question: "ok?", description: "Mine." },
    { id: "wait", name: "Wait", kind: "wait", waitSec: 5 },
  ],
  edges: [
    { from: "t", to: "triage" },
    { from: "triage", output: "yes", to: "ask" },
  ],
  retries: [60],
});

function setup({ withProvider = true }: { withProvider?: boolean } = {}) {
  Object.assign(st, { asks: [], answer: () => ({ descriptions: [] }), gate: null, fail: null });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-describe-"));
  dirs.push(home);
  const db = new DatabaseSync(path.join(home, "t.db"));
  dbs.push(db);
  const r = new Registry();
  r.register(provider);
  const e = new Engine({ db, home, registry: r, secrets: new MemorySecrets(), publish: () => {} });
  e.store.putConfig("project", { id: "pj", name: "Project" });
  if (withProvider) e.store.putConfig("provider", { id: "ai", name: "My AI", type: "sd-ai", config: {}, isDefault: true });
  e.store.putConfig("pipeline", cfg() as never);
  e.runs.saveVersion(e.store.getConfig("pipeline", "inbox")!, "save");
  const logs: string[] = [];
  const d = new StepDescriber({ engine: e, log: (m) => logs.push(m), debounceMs: 5 });
  describers.push(d);
  const versions = () => db.prepare("SELECT version, source FROM graph_versions WHERE pipeline = 'inbox' ORDER BY version").all() as { version: number; source: string }[];
  return { e, d, logs, versions };
}

const answers = (...a: [string, string][]) => () => ({ descriptions: a.map(([id, description]) => ({ id, description })) });
const desc = (e: Engine, id: string) => e.store.getConfig("pipeline", "inbox")!.steps.find((s) => s.id === id)?.description;

describe("step describer", () => {
  it("fills only empty steps in one call, in one build, and leaves running alone", async () => {
    const s = setup();
    st.answer = answers(["triage", "  Decides if it\nis a bug. "], ["wait", "Waits five seconds."], ["ask", "Overwrite!"]);
    const r = await s.d.describe("inbox");
    expect(r).toEqual({ filled: 2 });
    expect(st.asks).toHaveLength(1);
    expect(desc(s.e, "triage")).toBe("Decides if it is a bug.");
    expect(desc(s.e, "wait")).toBe("Waits five seconds.");
    expect(desc(s.e, "ask")).toBe("Mine.");
    expect(s.e.store.getConfig("pipeline", "inbox")!.running).toBe(true);
    expect(s.versions().map((v) => v.source)).toEqual(["save", "describe"]);
  });

  it("turned off, it writes none by itself, and still does when you ask", async () => {
    const s = setup();
    st.answer = answers(["triage", "Decides if it is a bug."]);
    const run = (c: string, a: object = {}) => (describeCommands({ engine: s.e, describer: s.d })[c]!.run as (a: unknown, c?: unknown) => unknown)(a);
    expect(await run("describe.settings")).toEqual({ auto: true });
    expect(await run("describe.set", { auto: false })).toEqual({ auto: false });
    s.d.queue("inbox");
    s.d.sweep();
    await s.d.idle();
    expect(st.asks).toHaveLength(0);
    await run("pipeline.describe", { id: "inbox" });
    expect(desc(s.e, "triage")).toBe("Decides if it is a bug.");
  });

  it("only asks for the empty steps", async () => {
    const s = setup();
    st.answer = answers(["triage", "A."], ["wait", "B."]);
    await s.d.describe("inbox");
    expect(st.asks[0]!.prompt).not.toContain('"id": "ask"');
    expect(st.asks[0]!.prompt).toContain('"id": "triage"');
  });

  it("ignores ids that don't exist", async () => {
    const s = setup();
    st.answer = answers(["nope", "Nothing."]);
    expect(await s.d.describe("inbox")).toEqual({ filled: 0 });
    expect(s.versions()).toHaveLength(1);
  });

  it("drops an answer when the step changed or got a description in the meantime", async () => {
    const s = setup();
    let release!: () => void;
    st.gate = new Promise<void>((r) => (release = r));
    st.answer = answers(["triage", "Old."], ["wait", "Waits."]);
    const p = s.d.describe("inbox");
    await new Promise((r) => setTimeout(r, 50));
    const cur = s.e.store.getConfig("pipeline", "inbox")!;
    s.e.store.putConfig("pipeline", { ...cur, steps: cur.steps.map((x) => (x.id === "triage" ? { ...x, prompt: "Changed" } : x.id === "wait" ? { ...x, description: "Typed by you." } : x)) } as never);
    release();
    expect(await p).toEqual({ filled: 0 });
    expect(desc(s.e, "triage")).toBeUndefined();
    expect(desc(s.e, "wait")).toBe("Typed by you.");
  });

  it("makes no call and no build with no provider, or a paused app or project", async () => {
    const none = setup({ withProvider: false });
    expect((await none.d.describe("inbox")).skipped).toMatch(/provider/i);
    expect(st.asks).toHaveLength(0);
    const a = setup();
    a.e.setPaused(true);
    expect((await a.d.describe("inbox")).skipped).toBeTruthy();
    a.e.setPaused(false);
    a.e.setProjectPaused("pj", true);
    expect((await a.d.describe("inbox")).skipped).toBeTruthy();
    expect(st.asks).toHaveLength(0);
    expect(a.versions()).toHaveLength(1);
  });

  it("logs and doesn't throw when the AI call fails", async () => {
    const s = setup();
    st.fail = new Error("offline");
    const r = await s.d.describe("inbox");
    expect(r.filled).toBe(0);
    expect(r.skipped).toBeTruthy();
    expect(s.logs.join("\n")).toContain("describe inbox");
    expect(s.versions()).toHaveLength(1);
  });

  it("doesn't ask again for a step that came back without an answer", async () => {
    const s = setup();
    st.answer = answers(["triage", "Done."]);
    s.d.sweep();
    await s.d.idle();
    expect(st.asks).toHaveLength(1);
    expect(desc(s.e, "triage")).toBe("Done.");
    s.d.sweep();
    await s.d.idle();
    expect(st.asks).toHaveLength(1);
  });

  it("writes nothing after stop()", async () => {
    const s = setup();
    let release!: () => void;
    st.gate = new Promise<void>((r) => (release = r));
    st.answer = answers(["triage", "Late."]);
    const p = s.d.describe("inbox");
    await new Promise((r) => setTimeout(r, 50));
    s.d.stop();
    release();
    expect((await p).filled).toBe(0);
    expect(desc(s.e, "triage")).toBeUndefined();
  });

  it("sends names and prompts, never input, config or secrets", () => {
    const p = cfg([
      { id: "a", name: "A", kind: "decision", method: "ai", prompt: "Is it a bug? key sk-abcdefghijklmnopqrstuv", input: { x: "TOPSECRETINPUT" }, config: { y: "TOPSECRETCONFIG" }, rules: [], outputs: [], writes: {} },
      { id: "b", name: "B", kind: "build", mode: "text", prompt: "Write it.", input: { x: "TOPSECRETINPUT" }, rules: [], outputs: [], writes: {} },
    ]) as never as import("../src/core/graph.js").PipelineConfig;
    const prompt = buildDescribePrompt(p, p.steps);
    expect(prompt).not.toContain("TOPSECRET");
    expect(prompt).not.toContain("sk-abcdefghijklmnopqrstuv");
    expect(prompt).toContain("Write it.");
  });

  it("pipeline.describe returns counts", async () => {
    const s = setup();
    st.answer = answers(["triage", "A."], ["wait", "B."]);
    const table = describeCommands({ engine: s.e, describer: s.d });
    const r = (await dispatch(table, "pipeline.describe", { id: "inbox" }, { origin: "ui" })) as any;
    expect(r.ok).toBe(true);
    expect(r.result).toEqual({ pipelines: [{ id: "inbox", filled: 2 }] });
  });
});
