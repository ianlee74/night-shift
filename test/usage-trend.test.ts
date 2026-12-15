import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { usageSummary } from "../src/host/reports.js";

let cleanup: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

const DAY = 86_400_000;
const T0 = Math.floor(Date.now() / DAY) * DAY;

function engine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-usage-trend-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  const e = new Engine({ db, home: dir, registry: new Registry(), secrets: new MemorySecrets(), clock: () => T0 + 5 * DAY });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  return e;
}

const call = (e: Engine, at: number, pipeline: string, model: string, cost: number) =>
  e.store.db.prepare("INSERT INTO ai_calls (at, kind, provider, pipeline, model, cost_usd, ok) VALUES (?, 'ask', 'p', ?, ?, ?, 1)").run(at, pipeline, model, cost);

describe("usage summary breakdown prev", () => {
  const seed = (e: Engine) => {
    // Range: T0+2d..T0+4d. Previous: T0..T0+2d.
    call(e, T0 + 3 * DAY, "pa", "m1", 1);
    call(e, T0 + 3 * DAY, "pa", "m2", 3);
    call(e, T0 + 3 * DAY, "pb", "m1", 2);
    call(e, T0 + DAY, "pa", "m1", 0.5);
    call(e, T0 + DAY, "pa", "m1", 1.5);
    call(e, T0 + DAY, "old", "m1", 9);
  };
  const args = { from: T0 + 2 * DAY, to: T0 + 4 * DAY };

  it("carries prev by pipeline, and null for a key absent before", () => {
    const e = engine();
    seed(e);
    const u = usageSummary(e, { ...args, by: "pipeline", compare: "previous" });
    expect(u.breakdown.find((b) => b.key === "pa")?.prev).toEqual({ cost: 2, runs: 2, avgCost: 1 });
    expect(u.breakdown.find((b) => b.key === "pb")?.prev).toBeNull();
    expect(u.breakdown.find((b) => b.key === "old")).toBeUndefined();
  });

  it("carries prev by model", () => {
    const e = engine();
    seed(e);
    const u = usageSummary(e, { ...args, by: "model", compare: "previous" });
    expect(u.breakdown.find((b) => b.key === "m1")?.prev).toMatchObject({ runs: 3, cost: 11 });
    expect(u.breakdown.find((b) => b.key === "m2")?.prev).toBeNull();
  });

  it("uses an explicit comparison range, and has no prev when compare is off", () => {
    const e = engine();
    seed(e);
    const u = usageSummary(e, { ...args, by: "pipeline", compare: { from: T0, to: T0 + DAY + 1 } });
    expect(u.breakdown.find((b) => b.key === "pa")?.prev?.runs).toBe(2);
    for (const b of usageSummary(e, { ...args, by: "pipeline" }).breakdown) expect("prev" in b).toBe(false);
  });
});
