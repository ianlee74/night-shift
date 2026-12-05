import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PipelineConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { pruneTranscripts, transcriptDisk } from "../src/core/retention.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";

/** Transcript retention: only finished work's transcript folders, only after the set days. */

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const DAY = 86_400_000;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-retention-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
  const e = new Engine({ db, home: dir, registry: new Registry(), secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("pipeline", PipelineConfig.parse({ id: "p", name: "Docs", triage: "t", intake: [], routes: [] }));
  let ref = 0;
  const item = (stage: "done" | "cancelled" | "failed" | "building") => {
    const id = s.createWork({ pipeline: "p", origin: { connector: "c", ref: `r${ref++}` }, title: "x", triageWorker: "t" });
    if (stage !== "building") s.move(id, "building");
    s.move(id, stage);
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
  it("removes only done or cancelled work older than the setting, and keeps every usage row", () => {
    const { s, dir, clock, item, has } = setup();
    const done = item("done");
    const cancelled = item("cancelled");
    const failed = item("failed");
    const active = item("building");
    fs.mkdirSync(path.join(dir, "transcripts", "notes")); // not a work folder
    clock.now += 89 * DAY;
    expect(pruneTranscripts(s, dir, clock.now, 90).removed).toBe(0);
    clock.now += 2 * DAY;
    const r = pruneTranscripts(s, dir, clock.now, 90);
    expect(r).toEqual({ removed: 2, bytes: 2000 });
    expect([has(done), has(cancelled), has(failed), has(active)]).toEqual([false, false, true, true]);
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
    item("building");
    expect(await cmd("retention.get")).toEqual({ transcriptDays: 90, disk: { bytes: 2000, items: 2 } });
    clock.now += 10 * DAY;
    const r = await cmd("retention.set", { transcriptDays: 7 });
    expect(r).toEqual({ transcriptDays: 7, pruned: { removed: 1, bytes: 1000 } });
    expect(has(a)).toBe(false);
    expect(transcriptDisk(dir)).toEqual({ bytes: 1000, items: 1 });
    await expect(cmd("retention.set", { transcriptDays: -1 })).rejects.toThrow(/0 or more/);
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
