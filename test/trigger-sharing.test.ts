import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectConfig } from "../src/core/config.js";
import { Engine, isDue, isDueSoon } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { defineConnector, defineProvider } from "../src/sdk/index.js";

/** Triggers whose call would be shared are checked together, a little early. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

/** Polls made, as "connection:key". */
const polls: string[] = [];

const acct = defineConnector({
  kind: "connector",
  type: "acct",
  title: "Account",
  intakeQuery: (z) => z.object({ key: z.string().optional(), id: z.string().optional() }),
  create: (ctx) => ({
    tools: () => [],
    call: async () => ({}),
    intake: {
      poll: async (q) => (polls.push(`${ctx.id}:${(q as { id?: string }).id ?? ""}`), { items: [], cursor: null }),
      shareKey: (q) => (q as { key?: string }).key ?? null,
    },
  }),
});
const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });

interface Spec {
  id: string;
  interval: number;
  key?: string;
  connector?: string;
  running?: boolean;
  project?: string;
}

function setup(specs: Spec[]) {
  polls.length = 0;
  const r = new Registry();
  for (const m of [acct, provider]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-share-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  let now = Date.now();
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => now });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  for (const c of ["c1", "c2"]) s.putConfig("connector", { id: c, name: c, type: "acct", config: {}, enabled: true });
  s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
  s.putConfig("project", ProjectConfig.parse({ id: "web", name: "Website" }));
  for (const sp of specs)
    s.putConfig(
      "pipeline",
      PipelineConfig.parse({
        id: sp.id,
        name: sp.id,
        running: sp.running ?? true,
        retries: [],
        ...(sp.project ? { project: sp.project } : {}),
        triggers: [{ id: "in", kind: "connector", connector: sp.connector ?? "c1", intervalSec: sp.interval, query: { id: sp.id, ...(sp.key ? { key: sp.key } : {}) } }],
        steps: [{ id: "x", name: "X", kind: "action", connector: "c1", tool: "t", input: {} }],
        edges: [{ from: "in", to: "x" }],
      }),
    );
  const at = async (sec: number) => {
    now = t0 + sec * 1000;
    e.tick();
    await e.idle();
  };
  const t0 = now;
  const took = () => polls.splice(0).map((p) => p.split(":")[1]!).sort();
  return { e, s, at, took, set: (sec: number) => (now = t0 + sec * 1000) };
}

describe("checking triggers together when they would share a call", () => {
  it("pulls in a trigger with the same key that is due within half its interval, and no other", async () => {
    const { at, took } = setup([
      { id: "fast", interval: 60, key: "K" },
      { id: "soon", interval: 300, key: "K" },
      { id: "diff", interval: 300, key: "J" },
      { id: "nokey", interval: 300 },
      { id: "far", interval: 1000, key: "K" },
      { id: "other", interval: 300, key: "K", connector: "c2" },
    ]);
    await at(0);
    expect(took()).toEqual(["diff", "far", "fast", "nokey", "other", "soon"]);
    // Nothing is due yet.
    await at(30);
    expect(took()).toEqual([]);
    // fast is due; soon (due at 300) isn't yet inside its window of 120 seconds (from 180).
    await at(170);
    expect(took()).toEqual(["fast"]);
    await at(230); // fast is due again, and soon is past the start of its window (180)
    expect(took()).toEqual(["fast", "soon"]);
  });

  it("doesn't pull a trigger in twice in a row", async () => {
    const { at, took } = setup([
      { id: "fast", interval: 60, key: "K" },
      { id: "slow", interval: 100, key: "K" },
    ]);
    await at(0);
    took();
    await at(61); // slow is due at 100, within 50 seconds: pulled in
    expect(took()).toEqual(["fast", "slow"]);
    await at(122); // slow would be due at 161, within the window again, but it was just pulled in
    expect(took()).toEqual(["fast"]);
    await at(162); // its own check
    expect(took()).toEqual(["fast", "slow"]);
  });

  it("doesn't pull in a paused, held or stopped pipeline", async () => {
    const { e, at, took } = setup([
      { id: "fast", interval: 60, key: "K" },
      { id: "paused", interval: 300, key: "K" },
      { id: "projpaused", interval: 300, key: "K", project: "web" },
      { id: "stopped", interval: 300, key: "K" },
      { id: "go", interval: 300, key: "K" },
    ]);
    await at(0);
    took();
    e.setPipelinePaused("paused", true);
    e.setProjectPaused("web", true);
    e.setRunning("stopped", false);
    await at(181);
    expect(took()).toEqual(["fast", "go"]);
  });

  it("pulls in nothing for a forced check", async () => {
    const { e, at, took, set } = setup([
      { id: "fast", interval: 60, key: "K" },
      { id: "soon", interval: 300, key: "K" },
    ]);
    await at(0);
    took();
    set(250);
    await e.checkTrigger("fast", "in");
    expect(took()).toEqual(["fast"]);
  });

  it("knows when a check is due soon", () => {
    const t = { id: "t", kind: "connector", connector: "c", intervalSec: 600, query: {} } as never;
    expect(isDue(t, 0, 600_000)).toBe(true);
    expect(isDueSoon(t, 0, 600_000)).toBe(false); // due already
    expect(isDueSoon(t, 0, 479_999)).toBe(false); // the window is at most 2 minutes
    expect(isDueSoon(t, 0, 480_000)).toBe(true);
    const short = { id: "t", kind: "connector", connector: "c", intervalSec: 60, query: {} } as never;
    expect(isDueSoon(short, 0, 29_999)).toBe(false);
    expect(isDueSoon(short, 0, 30_000)).toBe(true);
    expect(isDueSoon(short, null, 30_000)).toBe(false);
  });
});
