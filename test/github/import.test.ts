import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { BUILTINS } from "../../src/builtin/index.js";
import { Engine } from "../../src/core/engine.js";
import { MemorySecrets } from "../../src/core/gateway.js";
import { Registry } from "../../src/core/modules.js";
import { dispatch } from "../../src/host/commands.js";
import { engineCommands } from "../../src/host/engine-commands.js";
import { planNightShift1Import } from "../../src/host/import-nightshift1.js";

/** The one-time Night Shift 1 import: reads its settings and project.yaml, makes configs with automation off. */

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanup.reverse()) c();
  cleanup = [];
});

function tmp(prefix: string) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanup.push(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

const YAML = [
  "version: 1",
  "name: My Game",
  "repos:",
  "  - { repo: o/game, short: game, default: true }",
  "  - { repo: o/content, short: content, checkout: 'game:content/' }",
  "rules: Keep it small.",
  "docs_to_read: [README.md]",
  "never_edit: [secrets/**]",
  "jobs:",
  "  triage: { interval_min: 10, cap_per_instance: 2, live_repro_skill: repro }",
  "  implementation: { interval_min: 5, cap_per_instance: 1, approval: always }",
  "  pull_requests: { interval_min: 15 }",
].join("\n");

/** A Night Shift 1 home with one good project (via config_override) and one with no config. */
function nightShift1() {
  const home = tmp("ns1-");
  const checkout = path.join(home, "game");
  fs.mkdirSync(checkout);
  const yaml = path.join(home, "game.project.yaml");
  fs.writeFileSync(yaml, YAML);
  const settings = {
    projects: [
      { repo: "o/game", checkout, config_override: yaml, automation: true, paused: ["pull_requests"] },
      { repo: "o/missing", checkout: path.join(home, "nope") },
    ],
  };
  fs.writeFileSync(path.join(home, "settings.json"), JSON.stringify(settings));
  return { home, checkout };
}

function engine() {
  const home = tmp("ns2-");
  const db = new DatabaseSync(path.join(home, "t.db"));
  cleanup.push(() => db.isOpen && db.close());
  const reg = new Registry();
  for (const m of BUILTINS) reg.register(m);
  const e = new Engine({ db, home, registry: reg, secrets: new MemorySecrets(), clock: () => Date.now() });
  const table = engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} });
  const call = async (cmd: string, args: unknown = {}) => {
    const r = await dispatch(table, cmd, args, { origin: "cli" });
    if (!r.ok) throw new Error(`${cmd}: ${r.error.message}`);
    return r.result as any;
  };
  return { s: e.store, call };
}

describe("Night Shift 1 import", () => {
  it("plans a pipeline per project from settings.json and project.yaml", () => {
    const { home, checkout } = nightShift1();
    const plan = planNightShift1Import(home);
    expect(plan.found).toBe(true);
    expect(plan.projects).toHaveLength(2);
    const [game, missing] = plan.projects;
    expect(missing!.errors![0]).toMatch(/doesn't exist/);
    expect(game!.errors).toBeUndefined();
    expect(game).toMatchObject({ id: "my-game", repo: "o/game", name: "My Game" });
    const c = game!.configs!;
    expect(c.connectors).toHaveLength(1);
    const gh = c.connectors[0]!.config as any;
    expect(gh.repos).toBeUndefined();
    expect((c.pipelines[0]!.uses as any)[c.connectors[0]!.id!].repos.map((r: any) => [r.repo, path.resolve(r.path)])).toEqual([
      ["o/game", checkout],
      ["o/content", path.join(checkout, "content")],
    ]);
    expect(c.workers.find((w) => w.role === "triage")!.cap).toBe(2);
    expect(c.workers.find((w) => w.role === "builder")!.cap).toBe(1);
    expect(JSON.stringify(c.workers)).toContain("Keep it small.");
    // Paused pull-request work stays off; the shortest interval wins.
    expect(c.pipelines[0]!.intake!.map((i) => [i.query, i.intervalSec])).toEqual([
      [{ queue: "triage" }, 300],
      [{ queue: "ready" }, 300],
    ]);
    expect(game!.notes.join("\n")).toMatch(/Automation was on/);
    expect(game!.notes.join("\n")).toMatch(/approval=always/);
    expect(game!.notes.join("\n")).toMatch(/live_repro_skill/);
  });

  it("finds nothing where Night Shift 1 never ran", () => {
    expect(planNightShift1Import(tmp("ns1-empty-"))).toMatchObject({ found: false, projects: [] });
  });

  it("dry-runs without saving, then imports with automation off, once", async () => {
    const { home } = nightShift1();
    const { s, call } = engine();
    const dry = await call("import.nightshift1", { dryRun: true, home });
    expect(dry.dryRun).toBe(true);
    expect(dry.projects.map((p: any) => p.status)).toEqual(["would import", "error"]);
    expect(s.listConfig("connector")).toHaveLength(0);
    expect(s.listConfig("worker")).toHaveLength(0);
    expect(s.listConfig("pipeline")).toHaveLength(0);

    const real = await call("import.nightshift1", { home });
    expect(real.projects.map((p: any) => p.status)).toEqual(["imported", "error"]);
    expect(s.listConfig("connector").map((c) => c.id)).toEqual(["my-game-github"]);
    expect(s.listConfig("worker")).toHaveLength(4);
    expect(s.listConfig("worker").every((w) => w.automation === false)).toBe(true);
    expect(s.listConfig("pipeline").map((p) => [p.id, p.automation])).toEqual([["my-game", false]]);

    const again = await call("import.nightshift1", { home });
    expect(again.projects[0].status).toBe("error");
    expect(again.projects[0].errors.join(" ")).toMatch(/Already exists/);
    expect(s.listConfig("worker")).toHaveLength(4);
  });

  it("fails clearly with no Night Shift 1 settings", async () => {
    const { call } = engine();
    await expect(call("import.nightshift1", { home: tmp("ns1-none-") })).rejects.toThrow(/settings/i);
  });
});
