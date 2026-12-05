import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PipelineConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { expectedSec, stageStats, workGrid } from "../src/host/reports.js";

/** Expected times and costs from real runs: stage statistics, Auto, and the cost outlier row. */

let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const MIN = 60_000;

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-times-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
  const e = new Engine({ db, home: dir, registry: new Registry(), secrets: new MemorySecrets(), clock: () => clock.now });
  const s = e.store;
  s.putConfig("pipeline", PipelineConfig.parse({ id: "p", name: "Docs", triage: "t", intake: [], routes: [] }));
  let ref = 0;
  /** An item that spends `buildMin` minutes building (plus `youMin` waiting on you) and `usd` there. */
  const finished = (buildMin: number, usd?: number, youMin = 0) => {
    const id = s.createWork({ pipeline: "p", origin: { connector: "c", ref: `r${ref++}` }, title: "x", triageWorker: "t" });
    s.move(id, "building");
    clock.now += (buildMin / 2) * MIN;
    if (youMin) {
      s.move(id, "needs_you");
      clock.now += youMin * MIN;
      s.move(id, "building");
    }
    clock.now += (buildMin / 2) * MIN;
    if (usd !== undefined) s.recordAi({ kind: "run", provider: "a", durationMs: 1, ok: true, workId: id, pipeline: "p", stage: "building", usage: { costUsd: usd, costSource: "vendor" } });
    s.move(id, "done");
    return id;
  };
  const cmd = async (name: string, args: object = {}) => {
    const res = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  return { e, s, clock, finished, cmd };
}

describe("stage statistics", () => {
  it("median and 90th percentile of finished items, leaving out time waiting on you", () => {
    const { e, finished } = setup();
    for (let m = 1; m <= 10; m++) finished(m * 10, m, m === 10 ? 500 : 0);
    const st = stageStats(e, "p").building!;
    expect(st.n).toBe(10);
    expect(st.medianSec).toBe(55 * 60);
    expect(st.p90Sec).toBe(90 * 60);
    expect(st.costN).toBe(10);
    expect(st.medianUsd).toBe(5.5);
    expect(st.p90Usd).toBe(9);
  });

  it("ignores items still running and items older than the window", () => {
    const { e, s, clock, finished } = setup();
    finished(10);
    clock.now += 31 * 24 * 60 * MIN;
    finished(20);
    const id = s.createWork({ pipeline: "p", origin: { connector: "c", ref: "open" }, title: "x", triageWorker: "t" });
    s.move(id, "building");
    clock.now += 5 * MIN;
    s.move(id, "delivering");
    const st = stageStats(e, "p");
    expect(st.building!.n).toBe(1);
    expect(st.building!.medianSec).toBe(20 * 60);
    expect(st.delivering).toBeUndefined();
  });

  it("Auto follows the 90th percentile once there are 10 samples; before that the default", () => {
    const stat = (n: number) => ({ n, medianSec: 60, p90Sec: 600, costN: 0 });
    expect(expectedSec("auto", "building", stat(9))).toBe(2 * 3600);
    expect(expectedSec("auto", "building", stat(10))).toBe(600);
    expect(expectedSec(300, "building", stat(10))).toBe(300);
    expect(expectedSec(undefined, "building", undefined)).toBe(2 * 3600);
  });

  it("Auto colours the overview from real runs", () => {
    const { e, s, clock, finished } = setup();
    for (let i = 0; i < 10; i++) finished(10);
    const p = s.getConfig("pipeline", "p")!;
    s.putConfig("pipeline", { ...p, expected: { building: "auto" } });
    const id = s.createWork({ pipeline: "p", origin: { connector: "c", ref: "slow" }, title: "slow one", triageWorker: "t" });
    s.move(id, "building");
    clock.now += 15 * MIN;
    const g = workGrid(e);
    expect(g.rows[0]!.cells.building.state).toBe("amber");
    expect(g.attention.find((a) => a.kind === "overdue")!.items[0]!.detail).toMatch(/expected 10m/);
  });

  it("a stage costing far more than usual shows under Needs attention", () => {
    const { e, s, finished } = setup();
    for (let i = 0; i < 10; i++) finished(10, 1);
    const id = s.createWork({ pipeline: "p", origin: { connector: "c", ref: "big" }, title: "big one", triageWorker: "t" });
    s.move(id, "building");
    s.recordAi({ kind: "run", provider: "a", durationMs: 1, ok: true, workId: id, pipeline: "p", stage: "building", usage: { costUsd: 1.5, costSource: "vendor" } });
    expect(workGrid(e).attention.find((a) => a.kind === "costly")).toBeUndefined();
    s.recordAi({ kind: "run", provider: "a", durationMs: 1, ok: true, workId: id, pipeline: "p", stage: "building", usage: { costUsd: 1, costSource: "vendor" } });
    const row = workGrid(e).attention.find((a) => a.kind === "costly")!;
    expect(row.items[0]!.detail).toMatch(/cost \$2\.50; usually up to \$1\.00/);
  });

  it("pipeline.times lists each stage with what's in use", async () => {
    const { finished, cmd, s } = setup();
    for (let i = 0; i < 3; i++) finished(10, 2);
    const p = s.getConfig("pipeline", "p")!;
    s.putConfig("pipeline", { ...p, expected: { building: "auto", delivering: 120 } });
    const rows = await cmd("pipeline.times", { id: "p" });
    expect(rows.find((r: any) => r.stage === "building")).toMatchObject({ setting: "auto", expectedSec: 7200, n: 3, p90Sec: 600, medianUsd: 2 });
    expect(rows.find((r: any) => r.stage === "delivering")).toMatchObject({ setting: 120, expectedSec: 120, n: 0 });
    expect(PipelineConfig.safeParse({ ...p, expected: { building: "soon" } }).success).toBe(false);
  });
});
