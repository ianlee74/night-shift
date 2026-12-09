import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import github from "../src/connectors/github.js";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineProvider } from "../src/sdk/index.js";

/** Copying a pipeline into a project (#63), and the checks that say what doesn't fit the project it's in. */

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
});

const provider = defineProvider({ kind: "provider", type: "cap", title: "Capture", create: () => ({ ask: async () => ({ value: {} }), run: async () => ({ text: "ok" }) }) });

const triage = (over: Record<string, unknown> = {}) =>
  PipelineConfig.parse({
    id: "triage",
    name: "Triage",
    project: "web",
    running: true,
    retries: [],
    triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: "repo:org/web label:bug" }, intervalSec: 60 }],
    steps: [{ id: "fix", name: "Fix", kind: "build", mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "gh", repo: "org/web" } }],
    edges: [{ from: "in", to: "fix" }],
    ...over,
  });

function setup() {
  const r = new Registry();
  for (const m of [github, provider]) r.register(m);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-copy-"));
  const db = new DatabaseSync(path.join(dir, "t.db"));
  const e = new Engine({ db, home: dir, registry: r, secrets: new MemorySecrets() });
  cleanup.push(() => (db.close(), fs.rmSync(dir, { recursive: true, force: true })));
  const s = e.store;
  s.putConfig("connector", { id: "gh", name: "GitHub", type: "github", config: {}, enabled: true });
  s.putConfig("provider", { id: "p", name: "P", type: "cap", config: {}, isDefault: true });
  s.putConfig("project", ProjectConfig.parse({ id: "web", name: "Website", workspace: { repos: [{ connector: "gh", repo: "org/web", access: "push" }] } }));
  s.putConfig("project", ProjectConfig.parse({ id: "api", name: "API", workspace: { repos: [{ connector: "gh", repo: "org/api", access: "push" }] } }));
  s.putConfig("pipeline", triage());
  const table = engineCommands({ engine: e, home: dir, modulesDir: path.join(dir, "modules"), reloadModules: async () => {} } as Parameters<typeof engineCommands>[0]);
  const run = async (cmd: string, args: unknown = {}) => {
    const res = (await dispatch(table, cmd, args, { origin: "ui" })) as { ok: true; result: any } | { ok: false; error: { message: string } };
    if (!res.ok) throw new Error(res.error.message);
    return res.result;
  };
  return { e, s, run };
}

describe("copying a pipeline", () => {
  it("into its own project: a new id, Copy of its name, stopped, the same graph", async () => {
    const { s, run } = setup();
    const r = await run("pipeline.copy", { id: "triage", project: "web" });
    expect(r).toMatchObject({ id: "copy-of-triage", name: "Copy of Triage", project: "web", from: "triage" });
    expect(r.problems.filter((x: any) => x.level === "error")).toEqual([]);
    const copy = s.getConfig("pipeline", "copy-of-triage")!;
    const source = s.getConfig("pipeline", "triage")!;
    expect(copy.running).toBe(false);
    expect({ ...copy, id: source.id, name: source.name, running: true }).toEqual(source);
    expect(source.running).toBe(true); // the source is left as it was

    // Again: the id is taken, so the next one is numbered.
    expect((await run("pipeline.copy", { id: "triage", project: "web" })).id).toBe("copy-of-triage-2");
  });

  const twoRepos = (s: Engine["store"]) =>
    s.putConfig("project", ProjectConfig.parse({ id: "api", name: "API", workspace: { repos: ["org/api", "org/api2"].map((repo) => ({ connector: "gh", repo, access: "push" })) } }));

  it("into a project with one repo: its steps move to that repo", async () => {
    const { s, run } = setup();
    const r = await run("pipeline.copy", { id: "triage", project: "api" });
    expect(s.getConfig("pipeline", r.id)!.steps[0]!.workspace).toMatchObject({ type: "git", connector: "gh", repo: "org/api" });
    expect(r.problems.filter((x: any) => x.level === "error")).toEqual([]);
    expect(s.getConfig("pipeline", "triage")!.steps[0]!.workspace).toMatchObject({ repo: "org/web" });
  });

  it("drops the workspace a One AI answer step kept, which nothing uses or shows", async () => {
    const { e, s, run } = setup();
    twoRepos(s);
    const steps = [{ id: "fix", name: "Fix", kind: "build", mode: "text", prompt: "Sum it up", workspace: { type: "git", connector: "gone", repo: "org/web" } }];
    s.putConfig("pipeline", triage({ steps })); // saved before workspaces were dropped
    expect(e.check(triage({ steps, project: "api" })).filter((x) => x.level === "error")).toEqual([]);
    const r = await run("pipeline.copy", { id: "triage", project: "api" });
    expect(s.getConfig("pipeline", r.id)!.steps[0]!.workspace).toBeUndefined();
    expect(r.problems.filter((x: any) => x.level === "error")).toEqual([]);
  });

  it("into another project: keeps its name, and says what doesn't fit there", async () => {
    const { s, run } = setup();
    twoRepos(s); // several repos: which one is yours to pick
    const r = await run("pipeline.copy", { id: "triage", project: "api", name: "API triage" });
    expect(r).toMatchObject({ id: "api-triage", name: "API triage", project: "api" });
    expect(r.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ level: "error", at: "fix", message: expect.stringMatching(/Fix works in org\/web, which isn't in the project API/) }),
        expect.objectContaining({ level: "warning", at: "in", message: expect.stringMatching(/search names org\/web, which isn't in the project API/) }),
      ]),
    );
    expect(s.getConfig("pipeline", "api-triage")!.project).toBe("api");
    // The repo outside the project is an error, so the copy can't start until it's changed.
    await expect(run("pipeline.start", { id: "api-triage" })).rejects.toThrow(/org\/web, which isn't in the project API/);

    // Pointed at the project's own repo, it fits and starts.
    const fixed = triage({ id: "api-triage", name: "API triage", project: "api", running: false, triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: "repo:org/api label:bug" }, intervalSec: 60 }], steps: [{ id: "fix", name: "Fix", kind: "build", mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "gh", repo: "org/api" } }] });
    expect((await run("pipeline.put", { config: fixed })).problems).toEqual([]);
    await run("pipeline.start", { id: "api-triage" });
    expect(s.getConfig("pipeline", "api-triage")!.running).toBe(true);
  });

  it("keeps the name within 80 characters, and numbers a long id that's taken", async () => {
    const { s, run } = setup();
    s.putConfig("pipeline", triage({ id: "long", name: "n".repeat(80) }));
    const a = await run("pipeline.copy", { id: "long", project: "web" });
    const b = await run("pipeline.copy", { id: "long", project: "web" });
    expect(a.name).toHaveLength(80);
    expect(b.id).toBe(`${a.id}-2`);
  });

  it("names the project and the pipeline it needs", async () => {
    const { run } = setup();
    await expect(run("pipeline.copy", { id: "triage" })).rejects.toThrow(/Which project/);
    await expect(run("pipeline.copy", { id: "nope", project: "web" })).rejects.toThrow();
    await expect(run("pipeline.copy", { id: "triage", project: "nope" })).rejects.toThrow();
  });
});

describe("a project's repos in the pipeline check", () => {
  it("is quiet when a project doesn't limit repos, or the step names none", async () => {
    const { e, s } = setup();
    s.putConfig("project", ProjectConfig.parse({ id: "open", name: "Open" }));
    expect(e.check(triage({ project: "open" }))).toEqual([]);
    expect(e.check(triage({ steps: [{ id: "fix", name: "Fix", kind: "build", mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "gh" } }] }))).toEqual([]);
  });
});
