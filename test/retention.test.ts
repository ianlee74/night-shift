import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { pruneTranscripts, transcriptDisk } from "../src/core/retention.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider } from "../src/sdk/index.js";

/**
 * Retention: transcripts (only finished work's folders, only after the set days), and the full step,
 * AI and tool logs (after `logDays`; costs, times and each run's path stay).
 */

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const DAY = 86_400_000;

const box = defineConnector({
  kind: "connector",
  type: "box",
  title: "Box",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [{ name: "file", access: "write", description: "Files it", input: (z) => z.object({ title: z.string() }) }],
    call: async () => ({ filed: true }),
    intake: { poll: async () => ({ items: [], cursor: null }) },
  }),
});
const ai = defineProvider({
  kind: "provider",
  type: "ret-ai",
  title: "AI",
  create: () => ({ ask: async () => ({ value: { output: "doc", reason: "a doc" }, model: "m", usage: { costUsd: 0.01, costSource: "vendor" as const } }) }),
});

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-retention-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
  const reg = new Registry();
  for (const m of [box, ai]) reg.register(m);
  const e = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "box", name: "Box", type: "box", config: {}, enabled: true });
  s.putConfig("provider", { id: "ai", name: "AI", type: "ret-ai", config: {}, isDefault: true });
  s.putConfig(
    "pipeline",
    PipelineConfig.parse({
      id: "p",
      name: "Docs",
      retries: [],
      triggers: [{ id: "in", kind: "connector", connector: "box" }],
      steps: [
        { id: "kind", name: "Kind", kind: "decision", method: "ai", prompt: "What is {{title}}?", outputs: ["doc", "other"] },
        { id: "file", name: "File it", kind: "action", connector: "box", tool: "file", input: { title: "{{title}}" } },
      ],
      edges: [
        { from: "in", to: "kind" },
        { from: "kind", output: "doc", to: "file" },
      ],
    }),
  );
  let ref = 0;
  const item = (stage: "done" | "cancelled" | "failed" | "running") => {
    const id = s.createWork({ pipeline: "p", origin: { connector: "c", ref: `r${ref++}` }, title: "x", triageWorker: "" });
    s.move(id, "running");
    if (stage !== "running") s.move(id, stage);
    const t = path.join(dir, "transcripts", String(id));
    fs.mkdirSync(t, { recursive: true });
    fs.writeFileSync(path.join(t, "s.jsonl"), "x".repeat(1000));
    s.recordAi({ kind: "run", provider: "a", durationMs: 1, ok: true, workId: id, pipeline: "p", stage: "building", usage: { costUsd: 1, costSource: "vendor" } });
    return id;
  };
  const has = (id: number) => fs.existsSync(path.join(dir, "transcripts", String(id)));
  const cmd = async (name: string, args: object = {}) => {
    const res = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  return { e, s, dir, clock, item, has, cmd };
}

describe("transcript retention", () => {
  it("removes only finished work older than the setting, and keeps every usage row", () => {
    const { s, dir, clock, item, has } = setup();
    const done = item("done");
    const cancelled = item("cancelled");
    const failed = item("failed");
    const active = item("running");
    fs.mkdirSync(path.join(dir, "transcripts", "notes")); // not a work folder
    clock.now += 89 * DAY;
    expect(pruneTranscripts(s, dir, clock.now, 90).removed).toBe(0);
    clock.now += 2 * DAY;
    const r = pruneTranscripts(s, dir, clock.now, 90);
    expect(r).toEqual({ removed: 3, bytes: 3000 });
    expect([has(done), has(cancelled), has(failed), has(active)]).toEqual([false, false, false, true]);
    expect(fs.existsSync(path.join(dir, "transcripts", "notes"))).toBe(true);
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM ai_calls").get()).toMatchObject({ n: 4 });
  });

  it("0 keeps transcripts forever, and a running item is never touched", () => {
    const { s, dir, clock, item, has } = setup();
    const a = item("done");
    const b = item("done");
    clock.now += 400 * DAY;
    expect(pruneTranscripts(s, dir, clock.now, 0).removed).toBe(0);
    expect(pruneTranscripts(s, dir, clock.now, 30, (id) => id === a).removed).toBe(1);
    expect([has(a), has(b)]).toEqual([true, false]);
  });

  it("commands report the setting and disk use, and saving a shorter time prunes now", async () => {
    const { dir, clock, item, has, cmd } = setup();
    const a = item("done");
    item("running");
    expect(await cmd("retention.get")).toEqual({ transcriptDays: 90, logDays: 30, projectLogDays: 0, disk: { bytes: 2000, items: 2 } });
    clock.now += 10 * DAY;
    const r = await cmd("retention.set", { transcriptDays: 7 });
    expect(r).toMatchObject({ transcriptDays: 7, logDays: 30, pruned: { transcripts: { removed: 1, bytes: 1000 } } });
    expect(has(a)).toBe(false);
    expect(transcriptDisk(dir)).toEqual({ bytes: 1000, items: 1 });
    await expect(cmd("retention.set", { transcriptDays: -1 })).rejects.toThrow(/0 or more/);
  });

  it("the app's default worktree folder is saved as a full path, and empty clears it", async () => {
    const { e, dir, cmd } = setup();
    expect(await cmd("worktrees.get")).toEqual({ folder: null, dataFolder: path.join(dir, "workspaces") });
    const root = path.join(os.tmpdir(), "ns-wt-root");
    expect(await cmd("worktrees.set", { folder: `  ${root} ` })).toMatchObject({ folder: root });
    expect(e.worktreeFolder).toBe(root);
    await expect(cmd("worktrees.set", { folder: "relative/wt" })).rejects.toThrow(/full path/);
    expect(await cmd("worktrees.set", { folder: "" })).toMatchObject({ folder: null });
    expect(e.worktreeFolder).toBeUndefined();
  });

  it("the engine prunes on its own as it ticks", () => {
    const { e, s, clock, item, has } = setup();
    s.setSetting("retention.transcriptDays", 1);
    const a = item("done");
    clock.now += 2 * DAY;
    e.tick();
    expect(has(a)).toBe(false);
  });
});

describe("log retention", () => {
  const run = async (t: ReturnType<typeof setup>) => {
    const id = t.e.testItem("p", undefined, { title: "a doc" });
    for (let i = 0; i < 5; i++) {
      t.e.tick();
      await t.e.idle();
    }
    // Test items stop before actions: let it go on.
    const held = t.e.runs.branches(id).find((b) => b.status === "paused");
    if (held) t.e.release({ branch: held.id });
    for (let i = 0; i < 5; i++) {
      t.e.tick();
      await t.e.idle();
    }
    return id;
  };
  const counts = (t: ReturnType<typeof setup>, id: number) => ({
    aiLogs: (t.s.db.prepare("SELECT COUNT(*) AS n FROM ai_logs").get() as { n: number }).n,
    stepInputs: t.e.runs.stepRuns(id).filter((r) => r.input !== null).length,
    toolInputs: (t.e.runs.toolCalls({ workId: id }) as { input: string | null }[]).filter((c) => c.input !== null).length,
  });

  it("drops full logs after logDays and keeps costs, times and the run's path", async () => {
    const t = setup();
    const id = await run(t);
    expect(t.s.work(id)!.stage).toBe("done");
    const before = counts(t, id);
    expect(before.aiLogs).toBeGreaterThan(0);
    expect(before.stepInputs).toBe(2);
    expect(before.toolInputs).toBe(1);
    t.clock.now += 29 * DAY;
    t.e.prune();
    expect(counts(t, id)).toEqual(before);
    t.clock.now += 2 * DAY;
    t.e.prune();
    expect(counts(t, id)).toEqual({ aiLogs: 0, stepInputs: 0, toolInputs: 0 });
    const runs = t.e.runs.stepRuns(id);
    expect(runs.map((r) => `${r.step}:${r.output}`)).toEqual(["kind:doc", "file:done"]);
    expect(runs[0]!.cost_usd).toBeCloseTo(0.01);
    expect(t.s.db.prepare("SELECT COUNT(*) AS n FROM ai_calls").get()).toMatchObject({ n: 1 });
  });

  it("0 keeps full logs forever", async () => {
    const t = setup();
    await t.cmd("retention.set", { logDays: 0 });
    const id = await run(t);
    const before = counts(t, id);
    t.clock.now += 400 * DAY;
    t.e.prune();
    expect(counts(t, id)).toEqual(before);
    expect(await t.cmd("retention.get")).toMatchObject({ logDays: 0 });
  });
});
