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
    expect(copy.unreviewed).toBe(true); // shows Not reviewed until someone marks it
    expect({ ...copy, id: source.id, name: source.name, running: true, unreviewed: undefined }).toEqual({ ...source, unreviewed: undefined });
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
    await run("pipeline.mark-reviewed", { id: "api-triage" });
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

describe("a copy's problems before and after it is made (#240)", () => {
  const msgs = (e: Engine, p: unknown) => e.check(PipelineConfig.parse(p)).filter((x) => x.level === "error");
  const mk = (project: string, over: Record<string, unknown>) => ({ id: "x", name: "X", project, running: false, retries: [], triggers: [], steps: [], edges: [], ...over });
  const withAccess = (s: Engine["store"], repos: { repo: string; access: string }[]) =>
    s.putConfig("project", ProjectConfig.parse({ id: "api", name: "API", workspace: { repos: repos.map((r) => ({ connector: "gh", ...r })) } }));

  it("a dry run returns the problems and the moved copy, and saves nothing", async () => {
    const { s, e, run } = setup();
    const r = await run("pipeline.copy", { id: "triage", project: "api", dryRun: true });
    expect(r).toMatchObject({ dryRun: true, project: "api", from: "triage" });
    expect(r.pipeline.steps[0].workspace.repo).toBe("org/api");
    expect(s.getConfig("pipeline", r.id)).toBeUndefined();
    expect(e.runs.listVersions(r.id)).toEqual([]);
    expect((await run("pipeline.copy", { id: "triage", project: "api" })).id).toBe(r.id);
  });

  it("marks each box using a connection the project can't", async () => {
    const { s, run } = setup();
    s.putConfig("project", ProjectConfig.parse({ id: "bare", name: "Bare", workspace: { connectors: [], repos: [] } }));
    const r = await run("pipeline.copy", { id: "triage", project: "bare", dryRun: true });
    const at = r.problems.filter((x: any) => /can't use GitHub/.test(x.message)).map((x: any) => x.at);
    expect(at.sort()).toEqual(["fix", "in"]);
  });

  it("flags a literal repo in a schedule trigger's input", async () => {
    const { e } = setup();
    const t = (repo: string) => mk("api", { triggers: [{ id: "tick", kind: "schedule", everySec: 3600, connector: "gh", tool: "list_issues", input: { repo } }] });
    expect(msgs(e, t("org/web"))).toEqual([expect.objectContaining({ at: "tick", message: expect.stringMatching(/uses org\/web, which isn't in the project API/) })]);
    expect(msgs(e, t("{repo}"))).toEqual([]);
    expect(msgs(e, t("api"))).toEqual([]);
  });

  it("flags tools that need more access than the repo gives", async () => {
    const { e, s } = setup();
    const step = (input: unknown) => mk("api", { steps: [{ id: "m", name: "Merge", kind: "action", connector: "gh", tool: "merge_pr", input }] });
    expect(msgs(e, step({ ref: "org/api#{number}" }))).toEqual([]);
    expect(msgs(e, step({ repo: "org/api" }))).toEqual([expect.objectContaining({ at: "m", message: expect.stringMatching(/calls merge_pr in org\/api, which needs merge; the project API lets its steps push there/) })]);
    expect(msgs(e, step({}))).toHaveLength(1); // the project's only repo
    withAccess(s, [{ repo: "org/api", access: "merge" }]);
    expect(msgs(e, step({ repo: "org/api" }))).toEqual([]);
  });

  it("flags a worktree needing branch and a git-push needing push", async () => {
    const { e, s } = setup();
    const p = mk("api", {
      steps: [
        { id: "w", name: "Work", kind: "build", mode: "agent", prompt: "go", workspace: { type: "git", connector: "gh", repo: "org/api" } },
        { id: "push", name: "Push", kind: "action", function: "git-push" },
      ],
      edges: [{ from: "w", to: "push" }],
    });
    withAccess(s, [{ repo: "org/api", access: "read" }]);
    expect(msgs(e, p).map((x) => x.at)).toEqual(expect.arrayContaining(["w", "push"]));
    expect(msgs(e, p).find((x) => x.at === "w")!.message).toMatch(/needs branch/);
    withAccess(s, [{ repo: "org/api", access: "branch" }]);
    expect(msgs(e, p)).toEqual([expect.objectContaining({ at: "push", message: expect.stringMatching(/needs push/) })]);
  });

  it("flags nothing new in a project with no boundary, or in a fitting pipeline", async () => {
    const { e, s, run } = setup();
    s.putConfig("project", ProjectConfig.parse({ id: "open", name: "Open" }));
    expect(msgs(e, mk("open", { steps: [{ id: "m", name: "Merge", kind: "action", connector: "gh", tool: "merge_pr", input: { repo: "org/zzz" } }] }))).toEqual([]);
    expect((await run("pipeline.copy", { id: "triage", project: "web", dryRun: true })).problems).toEqual([]);
  });
});
