import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, defineWorker, type IntakeItem } from "../src/sdk/index.js";
import { lineDiff } from "../src/shared/diff.js";

/** Prompt history: versions by content, prompt files, what each call used, revert, and import. */

let st: { tickets: IntakeItem[]; seen: string[] };
beforeEach(() => {
  st = { tickets: [], seen: [] };
});

const tickets = defineConnector({
  kind: "connector",
  type: "f-tickets",
  title: "Tickets",
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: st.tickets, cursor: null }) } }),
});
const ai = defineProvider({
  kind: "provider",
  type: "f-ai",
  title: "AI",
  create: () => ({ ask: async () => ({ value: { ok: true }, model: "m", usage: { costUsd: 0.01, costSource: "vendor" as const } }) }),
});
const triage = defineWorker({ kind: "worker", name: "f-triage", title: "T", role: "triage", triage: async (w) => ({ kind: "ready", type: "doc", description: w.description }) });
const builder = defineWorker({
  kind: "worker",
  name: "f-builder",
  title: "Builder",
  role: "builder",
  prompts: ["instructions"],
  build: async (_w, ctx) => {
    st.seen.push(String((ctx.worker.config as { instructions?: string }).instructions));
    await ctx.ai.ask({ prompt: "step", schema: (z) => z.object({ ok: z.boolean() }) });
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-prompts-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
  const r = new Registry();
  for (const m of [tickets, ai, triage, builder]) r.register(m);
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "f-tickets", config: {}, enabled: true });
  s.putConfig("provider", { id: "a", name: "Alpha", type: "f-ai", config: {}, isDefault: true, failover: [] });
  s.putConfig("worker", { id: "triage", name: "triage", role: "triage", module: "f-triage", config: {}, grants: [{ connector: "tickets", access: "read" }], accepts: [], automation: true, enabled: true, cap: 1, priority: 0, intervalSec: 60 });
  const bw = { id: "b", name: "Writer", role: "builder", module: "f-builder", config: { instructions: "Be brief." }, grants: [], accepts: [{ type: "doc" }], automation: true, enabled: true, cap: 1, priority: 0, intervalSec: 60, promptFiles: {} };
  s.putConfig("worker", bw);
  s.putConfig("pipeline", { id: "p", name: "Docs", automation: true, intake: [{ connector: "tickets", query: {}, intervalSec: 60 }], triage: "triage", routes: [{ type: "doc" }], retries: [60, 600], expected: {} });
  const settle = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      e.tick();
      await e.idle();
    }
  };
  const cmd = async (name: string, args: object = {}) => {
    const res = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  let n = 0;
  const ticket = async () => {
    st.tickets = [{ ref: `T${++n}`, title: `Ticket ${n}`, body: "write it", version: "1" }];
    clock.now += 61_000;
    await settle();
    return s.listWork().find((w) => w.origin_ref === `T${n}`)!;
  };
  const used = (workId: number) => (s.aiCalls(workId) as { stage: string; prompts: string | null }[]).filter((c) => c.stage === "building").map((c) => JSON.parse(c.prompts ?? "null"));
  return { e, s, dir, bw, cmd, ticket, used };
}

describe("prompt history", () => {
  it("saves a version only when the text changes, and each call records the version it used", async () => {
    const { s, bw, ticket, used } = setup();
    expect(s.promptHistory("b", "instructions").map((v) => v.version)).toEqual([1]);
    s.putConfig("worker", { ...bw, name: "Renamed" }); // not a prompt change
    expect(s.promptHistory("b", "instructions")).toHaveLength(1);
    const w1 = await ticket();
    expect(w1.stage).toBe("done");
    expect(used(w1.id)).toEqual([{ instructions: "v1" }]);

    s.putConfig("worker", { ...bw, config: { instructions: "Be thorough." } });
    const w2 = await ticket();
    expect(used(w2.id)).toEqual([{ instructions: "v2" }]);
    expect(st.seen).toEqual(["Be brief.", "Be thorough."]);
    expect(s.promptHistory("b", "instructions").map((v) => [v.version, v.text])).toEqual([
      [2, "Be thorough."],
      [1, "Be brief."],
    ]);
  });

  it("reads a prompt file when a step starts, versions it by content, and fails the step if it's missing", async () => {
    const { s, dir, bw, cmd, ticket, used } = setup();
    const file = path.join(dir, "instructions.md");
    fs.writeFileSync(file, "From the file.");
    await cmd("worker.put", { config: { ...bw, promptFiles: { instructions: file } } });
    const w1 = await ticket();
    expect(st.seen).toEqual(["From the file."]);
    expect(used(w1.id)).toEqual([{ instructions: "v2" }]);
    expect(s.promptHistory("b", "instructions")[0]).toMatchObject({ version: 2, source: `file:${path.resolve(file)}` });

    const w2 = await ticket(); // unchanged file: same version
    expect(used(w2.id)).toEqual([{ instructions: "v2" }]);

    fs.writeFileSync(file, "Edited file.");
    const w3 = await ticket();
    expect(used(w3.id)).toEqual([{ instructions: "v3" }]);

    fs.rmSync(file);
    const w4 = await ticket();
    const ev = (s.timeline(w4.id) as { text: string }[]).map((x) => x.text).join("\n");
    expect(ev).toMatch(/instructions prompt file .* can't be read/);
    expect(st.seen).toHaveLength(3);
  });

  it("rejects a prompt file for a key the module doesn't have", async () => {
    const { bw, cmd } = setup();
    await expect(cmd("worker.put", { config: { ...bw, promptFiles: { other: "x.md" } } })).rejects.toThrow(/has no prompt "other"/);
  });

  it("worker.prompts lists the versions and which is in use; revert puts an old one back as a new version", async () => {
    const { s, dir, bw, cmd } = setup();
    s.putConfig("worker", { ...bw, config: { instructions: "Second." } });
    const file = path.join(dir, "p.md");
    fs.writeFileSync(file, "Filed.");
    await cmd("worker.put", { config: { ...bw, config: { instructions: "Second." }, promptFiles: { instructions: file } } });
    let info = (await cmd("worker.prompts", { id: "b" }))[0];
    expect(info).toMatchObject({ key: "instructions", file, current: null });

    const r = await cmd("worker.prompt-revert", { id: "b", key: "instructions", version: 1 });
    expect(r).toEqual({ id: "b", key: "instructions", version: 3 });
    const w = s.getConfig("worker", "b")!;
    expect(w.config).toEqual({ instructions: "Be brief." });
    expect(w.promptFiles).toEqual({});
    info = (await cmd("worker.prompts", { id: "b" }))[0];
    expect(info.current).toBe(3);
    expect(info.versions.map((v: { version: number }) => v.version)).toEqual([3, 2, 1]);
    await expect(cmd("worker.prompt-revert", { id: "b", key: "instructions", version: 9 })).rejects.toThrow(/no version 9/);
  });

  it("keeps the verify rule's history too", async () => {
    const { s, bw, cmd } = setup();
    s.putConfig("worker", { ...bw, verify: { mode: "when", when: "It has the label.", checklist: "" } });
    s.putConfig("worker", { ...bw, verify: { mode: "when", when: "It has the other label.", checklist: "" } });
    const info = (await cmd("worker.prompts", { id: "b" })).find((p: { key: string }) => p.key === "verify.when");
    expect(info.versions.map((v: { text: string }) => v.text)).toEqual(["It has the other label.", "It has the label."]);
    await cmd("worker.prompt-revert", { id: "b", key: "verify.when", version: 1 });
    expect(s.getConfig("worker", "b")!.verify?.when).toBe("It has the label.");
  });

  it("an imported pipeline file never brings prompt file paths with it", async () => {
    const { cmd } = setup();
    const yaml = [
      "nightShift: 1",
      "workers:",
      "  - {id: b2, name: B2, role: builder, module: f-builder, config: {instructions: hi}, grants: [], accepts: [{type: doc}], promptFiles: {instructions: 'C:/Users/someone/.ssh/id_rsa'}}",
    ].join("\n");
    const r = await cmd("pipeline.import", { yaml });
    expect(r.droppedPromptFiles).toEqual([{ worker: "b2", key: "instructions", path: "C:/Users/someone/.ssh/id_rsa" }]);
    const w = await cmd("worker.show", { id: "b2" });
    expect(w.promptFiles ?? {}).toEqual({});
    expect(w.automation).toBe(false);
  });
});

describe("line diff", () => {
  it("marks removed and added lines", () => {
    expect(lineDiff("a\nb\nc", "a\nc\nd")).toEqual([
      { op: " ", line: "a" },
      { op: "-", line: "b" },
      { op: " ", line: "c" },
      { op: "+", line: "d" },
    ]);
  });
});
