import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { usageSummary } from "../src/host/reports.js";
import type { UsageFigures } from "../src/shared/ui.js";

let cleanup: (() => unknown)[] = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

const DAY = 86_400_000;
const T0 = Math.floor(Date.now() / DAY) * DAY;
/** Range: T0+2d..T0+4d. Previous: T0..T0+2d. */
const args = { from: T0 + 2 * DAY, to: T0 + 4 * DAY, providers: true };
const NOW = T0 + 3 * DAY;
const BEFORE = T0 + DAY;

function engine() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-provider-usage-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  const e = new Engine({ db, home: dir, registry: new Registry(), secrets: new MemorySecrets(), clock: () => T0 + 5 * DAY });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  return e;
}

interface Call {
  at?: number;
  cost?: number;
  source?: string;
  tokens?: number;
  ok?: boolean;
  failoverFrom?: string;
}
const call = (e: Engine, provider: string, model: string | null, c: Call = {}) =>
  e.store.db
    .prepare("INSERT INTO ai_calls (at, kind, provider, model, cost_usd, cost_source, input_tokens, ok, failover_from) VALUES (?, 'ask', ?, ?, ?, ?, ?, ?, ?)")
    .run(c.at ?? NOW, provider, model, c.cost ?? null, c.source ?? null, c.tokens ?? null, c.ok === false ? 0 : 1, c.failoverFrom ?? null);
const provider = (e: Engine, id: string, name: string) => e.store.putConfig("provider", { id, name, type: "fake-ai", config: {}, isDefault: false });
const report = (e: Engine, extra: object = {}) => usageSummary(e, { ...args, ...extra }).providers!;

describe("usage.summary providers", () => {
  it("counts one model under each provider it was used through", () => {
    const e = engine();
    call(e, "a", "m", { cost: 1, tokens: 10 });
    call(e, "b", "m", { cost: 3, tokens: 20 });
    call(e, "b", "m", { cost: 1, tokens: 5 });
    const rows = report(e).rows;
    expect(rows.map((r) => r.key)).toEqual(["b", "a"]);
    expect(rows[0]!.models).toEqual([{ model: "m", cost: 4, apiEquivalent: 0, unknownCost: 0, tokens: 25, runs: 2, avgCost: 2 }]);
    expect(rows[1]!.models).toEqual([{ model: "m", cost: 1, apiEquivalent: 0, unknownCost: 0, tokens: 10, runs: 1, avgCost: 1 }]);
  });

  it("lists calls recorded without a model as null", () => {
    const e = engine();
    call(e, "a", null, { ok: false });
    call(e, "a", "", { ok: false });
    call(e, "a", "m", { cost: 1 });
    const [a] = report(e).rows;
    expect(a!.runs).toBe(3);
    expect(a!.models.map((m) => [m.model, m.runs, m.unknownCost])).toEqual([
      ["m", 1, 0],
      [null, 2, 2],
    ]);
  });

  it("names providers: configured, removed, and two with one name", () => {
    const e = engine();
    provider(e, "cc", "Claude Code");
    provider(e, "o1", "OpenAI");
    provider(e, "o2", "OpenAI");
    for (const id of ["o2", "gone", "cc", "o1"]) call(e, id, "m", { cost: 1 });
    // Equal cost and calls: ordered by label.
    expect(report(e).rows.map((r) => [r.key, r.label])).toEqual([
      ["cc", "Claude Code"],
      ["gone", "gone (removed)"],
      ["o1", "OpenAI (o1)"],
      ["o2", "OpenAI (o2)"],
    ]);
  });

  it("adds up to the totals, and models to their provider", () => {
    const e = engine();
    call(e, "a", "m1", { cost: 0.1, source: "vendor", tokens: 100 });
    call(e, "a", "m2", { cost: 0.2, source: "api-equivalent", tokens: 200 });
    call(e, "a", "m2", { tokens: 7 }); // cost unknown
    call(e, "b", "m1", { cost: 0.7, source: "api-equivalent", tokens: 30 });
    call(e, "b", null, { ok: false });
    call(e, "c", "m3", { cost: 0.4, source: "price", tokens: 1, failoverFrom: "a" });
    const u = usageSummary(e, args);
    const same = (parts: UsageFigures[], whole: UsageFigures) => {
      for (const k of ["cost", "apiEquivalent", "unknownCost", "tokens", "runs"] as const) expect(parts.reduce((x, p) => x + p[k], 0)).toBeCloseTo(whole[k]);
    };
    expect(u.totals).toMatchObject({ runs: 6, unknownCost: 2, tokens: 338 });
    expect(u.totals.apiEquivalent).toBeCloseTo(0.9);
    same(u.providers!.rows, u.totals);
    for (const r of u.providers!.rows) same(r.models, r);
  });

  it("puts a failover call under the provider that answered", () => {
    const e = engine();
    call(e, "backup", "m", { cost: 1, failoverFrom: "main" });
    expect(report(e).rows.map((r) => r.key)).toEqual(["backup"]);
  });

  it("carries prev for providers and models, null for new ones", () => {
    const e = engine();
    call(e, "a", "m1", { cost: 3 });
    call(e, "a", "m2", { cost: 1 });
    call(e, "new", "m1", { cost: 1 });
    call(e, "a", "m1", { at: BEFORE, cost: 0.5 });
    call(e, "a", "m1", { at: BEFORE, cost: 1.5 });
    call(e, "old", "m2", { at: BEFORE, cost: 9 }); // m2 was used before, but not through a
    const rows = report(e, { compare: "previous" }).rows;
    expect(rows.map((r) => r.key)).toEqual(["a", "new"]);
    expect(rows[0]!.prev).toEqual({ cost: 2, runs: 2, avgCost: 1 });
    expect(rows[0]!.models.map((m) => [m.model, m.prev])).toEqual([
      ["m1", { cost: 2, runs: 2, avgCost: 1 }],
      ["m2", null],
    ]);
    expect(rows[1]!.prev).toBeNull();
    expect(rows[1]!.models[0]!.prev).toBeNull();
    for (const r of report(e).rows) for (const x of [r, ...r.models]) expect("prev" in x).toBe(false);
  });

  it("folds the series past six providers, but lists them all", () => {
    const e = engine();
    for (let i = 1; i <= 7; i++) call(e, `p${i}`, "m", { cost: i });
    const u = usageSummary(e, args);
    const { series, rows } = u.providers!;
    expect(series.keys).toEqual(["p7", "p6", "p5", "p4", "p3", "p2", "other"]);
    expect(rows).toHaveLength(7);
    const sum = series.points.flatMap((p) => Object.values(p.values)).reduce((x, v) => x + v, 0);
    expect(sum).toBeCloseTo(u.totals.cost);
  });

  it("is there only when asked for", () => {
    const e = engine();
    call(e, "a", "m", { cost: 1 });
    expect("providers" in usageSummary(e, { from: args.from, to: args.to })).toBe(false);
    expect("providers" in usageSummary(e, { ...args, providers: "yes" as unknown as boolean })).toBe(false);
  });

  it("labels breakdown rows by provider only", () => {
    const e = engine();
    provider(e, "cc", "Claude Code");
    call(e, "cc", "m", { cost: 1 });
    expect(usageSummary(e, { ...args, by: "provider" }).breakdown[0]).toMatchObject({ key: "cc", label: "Claude Code" });
    for (const by of ["model", "pipeline", "failover"] as const) expect("label" in usageSummary(e, { ...args, by }).breakdown[0]!).toBe(false);
  });
});
