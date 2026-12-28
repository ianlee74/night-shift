import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { TASK_KINDS } from "../src/core/ai.js";
import { migrateChains } from "../src/core/chains.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineProvider } from "../src/sdk/index.js";

/** Job chains: folding the old failover lists and default-model settings in, and routing on them. */

const prov = (id: string, o: { isDefault?: boolean; config?: object; failover?: object[] } = {}) => ({ id, isDefault: !!o.isDefault, config: o.config ?? {}, failover: (o.failover ?? []) as never[] });
const fo = (to: string, x: object = {}) => ({ to, tasks: [], switchBack: true, ...x });

describe("migrateChains", () => {
  it("puts each failover entry right after its provider's step, in every job that uses it", () => {
    const r = migrateChains({
      routing: { default: [{ provider: "cc" }], decide: [{ provider: "ts" }] },
      providers: [prov("cc", { isDefault: true, failover: [fo("api", { model: "sonnet-api", maxDailyUsd: 5 })] }), prov("api"), prov("ts")],
      tasks: TASK_KINDS,
      fillModels: false,
    });
    expect(r.changed).toBe(true);
    expect(r.routing.default).toEqual([{ provider: "cc" }, { provider: "api", model: "sonnet-api", maxDailyUsd: 5 }]);
    // decide doesn't use cc, so it's untouched; build inherits the default unchanged.
    expect(r.routing.decide).toEqual([{ provider: "ts" }]);
    expect(r.routing.build).toBeUndefined();
  });

  it("an entry limited to some jobs gives those jobs their own chain", () => {
    const r = migrateChains({ routing: {}, providers: [prov("cc", { isDefault: true, failover: [fo("api", { tasks: ["build"], switchBack: false })] }), prov("api")], tasks: TASK_KINDS, fillModels: false });
    expect(r.routing.default).toEqual([{ provider: "cc" }]);
    expect(r.routing.build).toEqual([{ provider: "cc" }, { provider: "api", switchBack: false }]);
    expect(r.routing.understand).toBeUndefined();
  });

  it("failover of a failover follows on, and a cycle stops", () => {
    const r = migrateChains({ routing: { default: [{ provider: "a" }] }, providers: [prov("a", { failover: [fo("b")] }), prov("b", { failover: [fo("c"), fo("a")] }), prov("c")], tasks: TASK_KINDS, fillModels: false });
    expect(r.routing.default!.map((s) => s.provider)).toEqual(["a", "b", "c"]);
  });

  it("fills a step's model from the provider's old settings, by the kind of call", () => {
    const r = migrateChains({ routing: {}, providers: [prov("cc", { isDefault: true, config: { model: "sonnet", askModel: "haiku" } })], tasks: TASK_KINDS, fillModels: true });
    expect(r.routing.default).toEqual([{ provider: "cc", model: "haiku" }]);
    expect(r.routing.build).toEqual([{ provider: "cc", model: "sonnet" }]);
    expect(r.routing.decide).toBeUndefined();
    // No Default image model: Images keeps using Most work's chain.
    expect(r.routing.image).toBeUndefined();
  });

  it("a job turned off stays off, and nothing changes when there's nothing to fold in", () => {
    const routing = { default: [{ provider: "a", model: "m" }], image: [] };
    const r = migrateChains({ routing, providers: [prov("a", { isDefault: true })], tasks: TASK_KINDS, fillModels: true });
    expect(r.changed).toBe(false);
    expect(r.routing.image).toEqual([]);
  });
});

describe("routing on chains", () => {
  let dirs: string[] = [];
  let dbs: DatabaseSync[] = [];
  afterEach(() => {
    for (const d of dbs) if (d.isOpen) d.close();
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs = [];
    dbs = [];
  });
  const ai = defineProvider({
    kind: "provider",
    type: "c-ai",
    title: "AI",
    create: (c) => ({
      ask: async (req) => ({ value: { ok: true }, model: req.model ?? `${(c.config as { name: string }).name}-default`, usage: { costUsd: 1, costSource: "vendor" as const } }),
      listModels: async () => [
        { id: "m-1", capabilities: ["ask"], released: "2026-01-01" },
        { id: "m-2", capabilities: ["ask"], released: "2026-06-01" },
      ],
    }),
  });
  function setup() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-chains-"));
    dirs.push(dir);
    const db = new DatabaseSync(path.join(dir, "t.db"));
    dbs.push(db);
    const clock = { now: Date.parse("2026-12-02T15:00:00Z") };
    const r = new Registry();
    r.register(ai);
    const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => clock.now });
    const s = e.store;
    for (const id of ["a", "b"]) s.putConfig("provider", { id, name: id.toUpperCase(), type: "c-ai", config: { name: id }, isDefault: id === "a" });
    const cmd = async (name: string, args: object = {}) => {
      const res = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
      if (!res.ok) throw new Error(res.error.message);
      return res.result;
    };
    const ask = (task: string, route: object = {}) => e.ai.askFull(route, { prompt: "q", schema: (z) => z.object({ ok: z.boolean() }) }, { task });
    const last = () => s.db.prepare("SELECT provider, model, failover_from, reason FROM ai_calls ORDER BY id DESC LIMIT 1").get() as any;
    return { e, s, cmd, ask, last, clock };
  }

  it("an existing home is moved over on start: failover lists into chains, default models filled in", () => {
    const { e } = setup();
    const s = e.store;
    s.putConfig("provider", { id: "a", name: "A", type: "c-ai", config: { name: "a", model: "m-2", askModel: "m-1" }, isDefault: true, failover: [{ to: "b", maxDailyUsd: 4, switchBack: false }] });
    s.setSetting("models.routing", { decide: [{ provider: "b" }] });
    s.setSetting("models.chains", false);
    // The app starts again on the same database.
    const r = new Registry();
    r.register(ai);
    const again = new Engine({ db: s.db, home: dirs.at(-1)!, registry: r, secrets: new MemorySecrets(), clock: () => Date.parse("2026-12-02T15:00:00Z") });
    expect(again.ai.routing()).toEqual({
      default: [{ provider: "a", model: "m-1" }, { provider: "b", maxDailyUsd: 4, switchBack: false }],
      build: [{ provider: "a", model: "m-2" }, { provider: "b", maxDailyUsd: 4, switchBack: false }],
      decide: [{ provider: "b" }],
    });
    expect(again.store.getConfig("provider", "a")!.failover).toEqual([]);
    // Once only: a later start changes nothing.
    again.ai.setRouting("build", []);
    again.ai.migrateChains();
    expect(again.ai.routing().build).toBeUndefined();
  });

  it("a signed-out first step moves on to the next, marked as standing in and within its cap", async () => {
    const { e, cmd, ask, last } = setup();
    await cmd("models.set-routing", { task: "default", choices: [{ provider: "a" }, { provider: "b", maxDailyUsd: 1.5 }] });
    (e.ai as any).problems.set("a", { at: 0, text: "not signed in" });
    await ask("quick");
    expect(last()).toMatchObject({ provider: "b", failover_from: "a" });
    await ask("quick");
    await expect(ask("quick")).rejects.toThrow(/failover to B has used today's \$1\.50/);
  });

  it("an override that's signed out falls back to the job's chain, unless it's asked for alone", async () => {
    const { e, cmd, ask } = setup();
    await cmd("models.set-routing", { task: "default", choices: [{ provider: "a" }, { provider: "b" }] });
    (e.ai as any).problems.set("a", { at: 0, text: "not signed in" });
    expect(await ask("quick", { provider: "a" })).toMatchObject({ model: "b-default" });
    await expect(ask("quick", { provider: "a", only: true })).rejects.toThrow(/A: not signed in/);
  });

  it("a provider test asks only that provider", async () => {
    const { s, cmd, last } = setup();
    await cmd("models.set-routing", { task: "default", choices: [{ provider: "a" }, { provider: "b" }] });
    s.setSetting("provider.paused.a", Date.parse("2026-12-02T18:00:00Z"));
    await expect(cmd("provider.test", { name: "a" })).rejects.toThrow(/usage limit/);
    expect(last()).toBeUndefined();
  });

  it("a model turned off isn't picked by newest:", async () => {
    const { e, cmd, ask, last } = setup();
    await e.ai.models("a");
    await cmd("models.set-routing", { task: "default", choices: [{ provider: "a", model: "newest:m-" }] });
    await ask("quick");
    expect(last().model).toBe("m-2");
    await cmd("models.offer", { provider: "a", model: "m-2", offered: false });
    expect((await e.ai.models("a")).find((m) => m.id === "m-2")).toMatchObject({ hidden: true });
    await ask("quick");
    expect(last().model).toBe("m-1");
  });

  it("an imported provider with a failover list is folded into the chains; removing one takes its steps out", async () => {
    const { e, cmd } = setup();
    await cmd("models.set-routing", { task: "default", choices: [{ provider: "a", model: "m-1" }] });
    await cmd("provider.put", { config: { id: "a", name: "A", type: "c-ai", config: { name: "a" }, isDefault: true, failover: [{ to: "b", maxDailyUsd: 2 }] } });
    expect(e.ai.chain("default")).toEqual([{ provider: "a", model: "m-1" }, { provider: "b", maxDailyUsd: 2 }]);
    expect(e.store.getConfig("provider", "a")!.failover).toEqual([]);
    await cmd("provider.remove", { id: "b" });
    expect(e.ai.chain("default")).toEqual([{ provider: "a", model: "m-1" }]);
  });
});

describe("Plan (Settings → AI)", async () => {
  const { planOf, withFirst, withFallback } = await import("../src/shared/plan.js");
  const cc = (model: string) => ({ provider: "cc", model });
  const api = (model: string, x: object = {}) => ({ provider: "api", model, maxDailyUsd: 5, ...x });
  const routing = { default: [cc("sonnet"), api("sonnet-api")], build: [cc("opus"), api("opus-api")], decide: [{ provider: "ts", model: "jev" }, cc("haiku")], image: [] };
  const chains = { ...routing, understand: routing.default, summarize: routing.default, quick: routing.default, deliver: routing.default, monitor: routing.default };

  it("reads the chains: a job fits when its later steps are just the plan's fallback", () => {
    const p = planOf(routing, chains);
    expect(p.primary).toEqual(cc("sonnet"));
    expect(p.fallback?.provider).toBe("api");
    const job = (t: string) => p.jobs.find((j) => j.task === t)!;
    expect(job("build")).toMatchObject({ own: true, fits: true, first: cc("opus") });
    expect(job("decide")).toMatchObject({ own: true, fits: false, more: 1 });
    expect(job("understand")).toMatchObject({ own: false, fits: true });
    expect(job("image")).toMatchObject({ off: true, fits: true });
  });

  it("a new first step keeps the job's fallback; a job that used Most work's gets its own", () => {
    expect(withFirst("build", cc("sonnet"), routing, chains)).toEqual([cc("sonnet"), api("opus-api")]);
    expect(withFirst("summarize", cc("haiku"), routing, chains)).toEqual([cc("haiku"), api("sonnet-api")]);
    expect(withFirst("summarize", null, routing, chains)).toBeNull();
  });

  it("the fallback clause sets the cap and switch-back on every saved chain's fallback steps", () => {
    const out = withFallback({ maxDailyUsd: 2, switchBack: false }, routing, planOf(routing, chains));
    expect(Object.keys(out).sort()).toEqual(["build", "default"]);
    expect(out.build).toEqual([cc("opus"), api("opus-api", { maxDailyUsd: 2, switchBack: false })]);
  });
});
