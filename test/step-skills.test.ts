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
import { runArgs } from "../src/providers/claude-code.js";
import { defineConnector, defineProvider, type IntakeItem, type ProviderRunRequest } from "../src/sdk/index.js";

/** An AI Work agent step's plugin skills: checked, staged, and given only to providers that load them. */

let runs: { provider: string; req: ProviderRunRequest }[] = [];
let tickets: IntakeItem[] = [];
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
beforeEach(() => {
  runs = [];
  tickets = [];
});
afterEach(() => {
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const source = defineConnector({ kind: "connector", type: "s-tickets", title: "Tickets", create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: tickets, cursor: null }) } }) });
const provider = (type: string, loadsSkills: boolean) =>
  defineProvider({
    kind: "provider",
    type,
    title: type,
    create: () => ({
      ...(loadsSkills ? { loadsSkills: true } : {}),
      ask: async () => ({ value: {}, model: "m" }),
      run: async (req) => {
        runs.push({ provider: type, req });
        return { text: "done", sessionId: req.sessionId };
      },
    }),
  });

function write(file: string, text: string) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

async function setup(skills: string[] | undefined, chain = ["plain", "skilled"]) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-step-skills-"));
  dirs.push(dir);
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const r = new Registry();
  for (const m of [source, provider("plain", false), provider("skilled", true)]) r.register(m);
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets(), clock: () => Date.parse("2026-12-09T12:00:00Z") });
  const s = e.store;
  s.putConfig("connector", { id: "tickets", name: "Tickets", type: "s-tickets", config: {}, enabled: true });
  for (const p of chain) s.putConfig("provider", { id: p, name: p, type: p, config: {}, isDefault: p === chain[0] });
  s.setSetting("models.routing", { build: chain.map((provider) => ({ provider })) });

  const mkt = path.join(dir, "market");
  write(path.join(mkt, ".claude-plugin", "marketplace.json"), JSON.stringify({ name: "m", plugins: [{ name: "tools", source: "./tools" }] }));
  write(path.join(mkt, "tools", "skills", "lint", "SKILL.md"), "---\nname: lint\ndescription: Lints.\n---\n");
  write(path.join(mkt, "tools", "skills", "release", "SKILL.md"), "---\nname: release\ndescription: Releases.\n---\n");
  await e.plugins.addMarketplace(mkt);
  await e.plugins.install("tools@m");

  const pipeline = {
    id: "p",
    name: "P",
    running: true,
    triggers: [{ id: "in", kind: "connector", connector: "tickets", intervalSec: 60 }],
    steps: [{ id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Do it.", ...(skills ? { skills } : {}) }],
    edges: [{ from: "in", to: "build" }],
  };
  s.putConfig("pipeline", pipeline as never);
  const settle = async () => {
    for (let i = 0; i < 6; i++) {
      e.tick();
      await e.idle();
    }
  };
  return { e, s, settle, pipeline };
}

describe("step skills", () => {
  it("are staged and go only to a provider that loads skills", async () => {
    const { s, settle } = await setup(["tools:lint"]);
    tickets = [{ ref: "T1", title: "T1", body: "x", version: "1" }];
    await settle();
    expect(s.listWork()[0]!.stage).toBe("done");
    expect(runs.map((r) => r.provider)).toEqual(["skilled"]);
    const sk = runs[0]!.req.skills!;
    expect(sk.map((x) => x.name)).toEqual(["tools:lint"]);
    expect(fs.readdirSync(path.join(sk[0]!.pluginDir, "skills"))).toEqual(["lint"]);
  });

  it("a step without skills runs anywhere, with none", async () => {
    const { settle } = await setup(undefined);
    tickets = [{ ref: "T1", title: "T1", body: "x", version: "1" }];
    await settle();
    expect(runs.map((r) => r.provider)).toEqual(["plain"]);
    expect(runs[0]!.req.skills).toBeUndefined();
  });

  it("with no provider that loads skills, the step says why", async () => {
    const { e, s, settle } = await setup(["tools"], ["plain"]);
    tickets = [{ ref: "T1", title: "T1", body: "x", version: "1" }];
    await settle();
    expect(runs).toEqual([]);
    const w = s.listWork()[0]!;
    expect(e.runs.branches(w.id)[0]!.reason).toMatch(/plain can't use plugin skills/);
  });

  it("a pick uninstalled after the check fails the step before any session starts", async () => {
    const { e, s, settle } = await setup(["tools:lint"]);
    e.plugins.uninstall("tools@m");
    tickets = [{ ref: "T1", title: "T1", body: "x", version: "1" }];
    await settle();
    expect(runs).toEqual([]);
    const w = s.listWork()[0]!;
    // It fails like any step error: retried later, with the reason on its branch.
    expect(e.runs.branches(w.id)[0]!.reason).toMatch(/uses skills that aren't installed \(Settings → Plugins\): tools:lint/);
    expect(e.buildSession(w.id)).toBeFalsy();
  });

  it("the plugin commands add, install and list", async () => {
    const { e } = await setup(undefined);
    const cmd = async (name: string, args: object = {}) => {
      const r = (await dispatch(engineCommands({ engine: e, home: "", modulesDir: "", reloadModules: async () => {} }), name, args, { origin: "ui" })) as any;
      if (!r.ok) throw new Error(r.error.message);
      return r.result;
    };
    const list = await cmd("plugin.list");
    expect(list.marketplaces.map((m: any) => [m.name, m.plugins.map((p: any) => [p.id, p.installed])])).toEqual([["m", [["tools@m", true]]]]);
    expect(list.skills.map((x: any) => x.name)).toEqual(["tools:lint", "tools:release"]);
    expect(list.skills[0].dir).toBeUndefined();
    expect(await cmd("plugin.uninstall", { id: "tools@m" })).toEqual({ removed: true });
    expect((await cmd("plugin.install", { id: "tools@m" })).skills).toEqual(["lint", "release"]);
    await expect(cmd("plugin.install", { id: "nope@m" })).rejects.toThrow(/no plugin named nope/);
    await expect(cmd("plugin.marketplace-add", { source: "not a source" })).rejects.toThrow(/isn't a GitHub repo/);
    expect(await cmd("plugin.marketplace-remove", { name: "m" })).toEqual({ removed: true, plugins: ["tools@m"] });
  });

  it("a pick that isn't installed is an error in the check", async () => {
    const { e, s } = await setup(["tools:nope"]);
    expect(e.check(s.getConfig("pipeline", "p")!).filter((p) => p.level === "error").map((p) => p.message)).toContain(`"Build" uses skills that aren't installed (Settings → Plugins): tools:nope.`);
  });
});

describe("Claude Code arguments", () => {
  const base = { sessionId: "s1", tools: ["Read", "Edit"], allowedTools: ["Read", "Edit(./**)"], dryRun: false };
  const skill = (pluginDir: string, name: string) => ({ id: `${name}@m`, name, description: "", dir: path.join(pluginDir, "skills", name), pluginDir });

  it("leave skills out when the step has none", () => {
    const a = runArgs(base, false);
    expect(a).not.toContain("--plugin-dir");
    expect(a[a.indexOf("--tools") + 1]).toBe("Read,Edit");
  });

  it("load no settings files, whatever the run: their allow rules would add to its own", () => {
    for (const req of [base, { ...base, dryRun: true }, { ...base, skills: [skill("/stage/a/tools", "tools:lint")] }])
      for (const resume of [false, true]) {
        const a = runArgs(req, resume);
        expect(a.filter((x, i) => a[i - 1] === "--setting-sources")).toEqual([""]);
      }
  });

  it("add the Skill tool and each staged plugin once", () => {
    const a = runArgs({ ...base, addDirs: ["/x"], skills: [skill("/stage/a/tools", "tools:lint"), skill("/stage/a/tools", "tools:release"), skill("/stage/b/docs", "docs:write")] }, true);
    expect(a.filter((x, i) => a[i - 1] === "--plugin-dir")).toEqual(["/stage/a/tools", "/stage/b/docs"]);
    expect(a[a.indexOf("--tools") + 1]).toBe("Read,Edit,Skill");
    expect(a[a.indexOf("--allowedTools") + 1]).toBe("Read,Edit(./**),Skill");
    expect(a.slice(0, 7)).toEqual(["-p", "--output-format", "stream-json", "--verbose", "--resume", "s1", "--add-dir"]);
  });

  it("keep the Skill tool in a dry run", () => {
    const a = runArgs({ ...base, dryRun: true, skills: [skill("/stage/a/tools", "tools:lint")] }, false);
    expect(a[a.indexOf("--tools") + 1]).toBe("Read,Skill");
  });
});
