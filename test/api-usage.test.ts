import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { apiUsage } from "../src/host/reports.js";
import { defineConnector } from "../src/sdk/index.js";

/** Spend → API usage: the report over tool calls and hourly counts, and the recording of counts. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const HOUR = 3_600_000;
const T0 = Math.floor(Date.now() / (24 * HOUR)) * 24 * HOUR;

const acct = defineConnector({
  kind: "connector",
  type: "acct",
  title: "Account",
  intakeQuery: (z) => z.object({}),
  create: () => ({
    tools: () => [],
    call: async () => undefined,
    intake: { poll: async () => ({ items: [], cursor: null }) },
  }),
});

function engine() {
  const r = new Registry();
  r.register(acct);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-api-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => T0 + 5 * HOUR });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  s.putConfig("connector", { id: "acct", name: "Account", type: "acct", config: {}, enabled: true });
  s.putConfig("project", ProjectConfig.parse({ id: "web", name: "Website" }));
  s.putConfig("project", ProjectConfig.parse({ id: "ops", name: "Operations" }));
  for (const [id, project] of [["pw", "web"], ["po", "ops"]] as const)
    s.putConfig(
      "pipeline",
      PipelineConfig.parse({ id, name: id, running: true, retries: [], project, triggers: [{ id: "in", kind: "connector", connector: "acct", intervalSec: 60 }], steps: [], edges: [] }),
    );
  return e;
}

const call = (e: Engine, at: number, connector: string, tool: string, ok: boolean, ms: number, pipeline: string | null, error?: string) => {
  let work: number | null = null;
  if (pipeline) {
    work = Number(
      e.store.db
        .prepare("INSERT INTO work (title, pipeline, stage, origin_connector, origin_ref, created_at, updated_at, stage_since) VALUES ('t', ?, 'done', 'acct', ?, ?, ?, ?)")
        .run(pipeline, `r${at}${tool}`, at, at, at).lastInsertRowid,
    );
  }
  e.store.db
    .prepare("INSERT INTO tool_calls (at, work_id, connector, tool, access, input, result, ok, error, duration_ms) VALUES (?, ?, ?, ?, ?, 'IN-SECRET', 'OUT-SECRET', ?, ?, ?)")
    .run(at, work, connector, tool, tool === "send" ? "write" : "read", ok ? 1 : 0, error ?? null, ms);
};

describe("api usage", () => {
  it("totals, breakdowns, scoping and privacy", () => {
    const e = engine();
    call(e, T0 + HOUR, "acct", "send", true, 100, "pw");
    call(e, T0 + HOUR, "acct", "get", false, 300, "po", "token abc123SECRET");
    call(e, T0 + 2 * HOUR, "gone", "get", true, 200, null);
    e.runs.countApi({ connector: "acct", pipeline: "pw", trigger: "in", kind: "poll", ok: true, ms: 50 });
    e.runs.countApi({ connector: "acct", pipeline: "pw", trigger: "in", kind: "poll", ok: false, ms: 70 });

    const args = { from: T0, to: T0 + 6 * HOUR };
    const u = apiUsage(e, args);
    expect(u.totals).toMatchObject({ calls: 5, failed: 2, reads: 4, writes: 1, polls: 2 });
    expect(u.totals.avgMs).toBeCloseTo((100 + 300 + 200 + 50 + 70) / 5);
    expect(u.series.bucket).toBe("hour");

    const byConn = apiUsage(e, args).breakdown;
    expect(byConn.find((b) => b.key === "acct")?.label).toBe("Account");
    expect(byConn.find((b) => b.key === "gone")?.label).toBe("gone (removed)");
    expect(apiUsage(e, { ...args, by: "kind" }).breakdown.map((b) => b.key).sort()).toEqual(["Tool call", "Trigger check"]);
    expect(apiUsage(e, { ...args, by: "outcome" }).breakdown.find((b) => b.key === "failed")?.calls).toBe(2);

    expect(apiUsage(e, { ...args, project: "web" }).totals.calls).toBe(3);
    expect(apiUsage(e, { ...args, compare: "previous" }).compare?.totals.calls).toBe(0);

    const json = JSON.stringify(u) + JSON.stringify(apiUsage(e, { ...args, by: "tool" }));
    for (const secret of ["IN-SECRET", "OUT-SECRET", "abc123SECRET"]) expect(json).not.toContain(secret);
  });

  it("breakdown rows carry prev when comparing", () => {
    const e = engine();
    // Range is T0+4h..T0+6h; the previous range is T0+2h..T0+4h.
    call(e, T0 + 5 * HOUR, "acct", "get", false, 100, "pw");
    call(e, T0 + 5 * HOUR, "acct", "get", true, 100, "pw");
    call(e, T0 + 5 * HOUR, "new", "get", true, 100, null);
    call(e, T0 + 3 * HOUR, "acct", "get", true, 300, "pw");
    call(e, T0 + 3 * HOUR, "gone", "get", true, 300, null);
    const args = { from: T0 + 4 * HOUR, to: T0 + 6 * HOUR };
    const u = apiUsage(e, { ...args, compare: "previous" });
    expect(u.breakdown.find((b) => b.key === "acct")?.prev).toEqual({ calls: 1, failed: 0, avgMs: 300 });
    expect(u.breakdown.find((b) => b.key === "new")?.prev).toBeNull();
    const explicit = apiUsage(e, { ...args, compare: { from: T0 + 2 * HOUR, to: T0 + 4 * HOUR } });
    expect(explicit.breakdown.find((b) => b.key === "acct")?.prev?.calls).toBe(1);
    for (const b of apiUsage(e, args).breakdown) expect("prev" in b).toBe(false);
  });

  it("splits the previous range by outcome the same way", () => {
    const e = engine();
    call(e, T0 + 5 * HOUR, "acct", "get", false, 100, "pw");
    call(e, T0 + 3 * HOUR, "acct", "get", false, 100, "pw");
    call(e, T0 + 3 * HOUR, "acct", "get", true, 100, "pw");
    const u = apiUsage(e, { from: T0 + 4 * HOUR, to: T0 + 6 * HOUR, by: "outcome", compare: "previous" });
    expect(u.breakdown.find((b) => b.key === "failed")?.prev?.calls).toBe(1);
    expect(u.breakdown.find((b) => b.key === "ok")).toBeUndefined();
  });

  it("rejects bad arguments", () => {
    const e = engine();
    expect(() => apiUsage(e, { from: 5, to: 5 })).toThrow();
    expect(() => apiUsage(e, { from: 0, to: 5, by: "connector; DROP TABLE" as never })).toThrow();
    expect(() => apiUsage(e, { from: 0, to: 5, stack: "x" as never })).toThrow();
  });

  it("counts within one hour in one row, and the store has the table and index", () => {
    const e = engine();
    for (let i = 0; i < 3; i++) e.runs.countApi({ connector: "acct", kind: "poll", ok: i !== 1, ms: 10 });
    expect(e.store.db.prepare("SELECT calls, failed, ms_total FROM api_counts").all()).toEqual([{ calls: 3, failed: 1, ms_total: 30 }]);
    expect(e.store.db.prepare("SELECT name FROM sqlite_master WHERE name = 'tool_calls_at'").all()).toHaveLength(1);
  });
});
