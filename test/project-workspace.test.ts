import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import github from "../src/connectors/github.js";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { branchPrefixOf, connectorAllowed, needAccess, preview, repoAccess, rulePath, runAccess, runSetup, worktreeRoot } from "../src/core/projects.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector, defineProvider, type ProviderRunRequest } from "../src/sdk/index.js";
import { FakeGitHub } from "./github/fakes.js";

/** A project's workspace: the repos, folders and connections its pipelines may use, and what agent runs start with. */

const project = (workspace?: unknown) => ProjectConfig.parse({ id: "hl", name: "Harbor Lights", ...(workspace ? { workspace } : {}) });

describe("project rules", () => {
  it("limit nothing without a workspace", () => {
    const p = project();
    expect(repoAccess(p, "github", "org/app")).toBe("merge");
    expect(connectorAllowed(p, "slack")).toBe(true);
    expect(runAccess(p, ["Read", "Edit"], false)).toEqual({ tools: ["Read", "Edit"], allowed: ["Read", "Edit"], addDirs: [], writeDirs: [] });
    expect(worktreeRoot(p, "/home", "/code/app", 7, "build")).toBe(path.join("/home", "workspaces", "7", "build"));
    expect(branchPrefixOf(undefined, p)).toBe("night-shift/");
  });

  it("say how far steps may go in each repo, and what to change", () => {
    const p = project({ repos: [{ connector: "github", repo: "org/app", access: "branch" }], connectors: ["discord"] });
    expect(repoAccess(p, "github", "ORG/app")).toBe("branch");
    expect(repoAccess(p, "github", "org/other")).toBeNull();
    expect(() => needAccess(p, "github", "org/app", "branch", "work")).not.toThrow();
    expect(() => needAccess(p, "github", "org/app", "push", "push a branch")).toThrow(/lets its steps branch in org\/app, and push a branch needs push. Change it in Projects → Settings/);
    expect(() => needAccess(p, "github", "org/other", "read", "read it")).toThrow(/org\/other isn't in the project Harbor Lights/);
    expect(connectorAllowed(p, "github")).toBe(true); // a repo's connection
    expect(connectorAllowed(p, "discord")).toBe(true);
    expect(connectorAllowed(p, "slack")).toBe(false);
  });

  it("put worktrees where the project says, with its branch prefix unless the step sets one", () => {
    const at = (worktrees: unknown) => project({ worktrees });
    expect(worktreeRoot(at({ where: "folder", folder: "/wt" }), "/home", "/code/app", 7, "build")).toBe(path.join("/wt", "7-build"));
    expect(worktreeRoot(at({ where: "beside" }), "/home", "/code/app", 7, "build")).toBe(path.join(path.resolve("/code"), "app.worktrees", "7-build"));
    // The app's default worktree folder: a folder per project, only for projects left on the default.
    expect(worktreeRoot(at({}), "/home", "/code/app", 7, "build", "/wt-root")).toBe(path.join("/wt-root", "hl", "7-build"));
    expect(worktreeRoot(project(), "/home", "/code/app", 7, "build", "/wt-root")).toBe(path.join("/wt-root", "hl", "7-build"));
    expect(worktreeRoot(undefined, "/home", "/code/app", 7, "build", "/wt-root")).toBe(path.join("/wt-root", "7-build"));
    expect(worktreeRoot(at({}), "/home", "/code/app", 7, "build", "  ")).toBe(path.join("/home", "workspaces", "7", "build"));
    expect(worktreeRoot(at({ where: "folder", folder: "/wt" }), "/home", "/code/app", 7, "build", "/wt-root")).toBe(path.join("/wt", "7-build"));
    expect(worktreeRoot(at({ where: "beside" }), "/home", "/code/app", 7, "build", "/wt-root")).toBe(path.join(path.resolve("/code"), "app.worktrees", "7-build"));
    expect(branchPrefixOf(undefined, at({ branchPrefix: "ns/" }))).toBe("ns/");
    expect(branchPrefixOf("mine/", at({ branchPrefix: "ns/" }))).toBe("mine/");
  });

  it("let agents change files only in their folder and the read-and-write folders, and add the shell commands", () => {
    const p = project({ folders: [{ path: "C:\\Art", write: false }, { path: "D:\\Notes\\", write: true }], shell: ["npm test:*"] });
    const r = runAccess(p, ["Read", "Edit", "Write"], false, "win32");
    expect(r.tools).toEqual(["Read", "Edit", "Write", "Bash(npm test:*)"]);
    expect(r.allowed).toEqual(["Bash(npm test:*)", "Edit(./**)", "Edit(D:/Notes/**)", "Read(./**)", "Read(C:/Art/**)", "Read(D:/Notes/**)"]);
    // Reading is by folder too: a bare Read, Glob or Grep rule would allow the whole disk.
    const q = runAccess(project({ repos: [{ connector: "github", repo: "org/app", access: "read", path: "E:\\app" }] }), ["Read", "Glob", "Grep"], true, "win32");
    expect(q).toMatchObject({ tools: ["Read", "Glob", "Grep"], allowed: ["Read(./**)", "Read(E:/app/**)"] });
    expect(r.addDirs).toEqual(["C:\\Art", "D:\\Notes\\"]);
    // A step with its own tools list gets no shell commands from the project.
    expect(runAccess(p, ["Read"], true, "win32").tools).toEqual(["Read"]);
    expect(rulePath("/srv/notes/", "linux")).toBe("//srv/notes");
  });

  it("preview secrets by name only", () => {
    const p = project({ repos: [{ connector: "github", repo: "org/app", access: "push" }], env: { NODE_ENV: "test" }, worktrees: { branchPrefix: "ns/", setup: "npm ci" } });
    const v = preview(p, "/home", { repo: "org/app", connector: "github", path: "/code/app", defaultBranch: "main" }, ["API_KEY"]);
    expect(v.env).toEqual(["NODE_ENV=test", "API_KEY=•••• (secret)"]);
    expect(v.branch).toBe("ns/<item>-<title> from main");
    expect(v.setup).toBe("npm ci");
    expect(v.may).toEqual(["read", "branch", "push"]);
    expect(v.cwd).toBe(path.join("/home", "workspaces", "<item>", "<step>", "app"));
    expect(preview(p, "/home", { repo: "org/app", connector: "github", path: "/code/app", defaultBranch: "main" }, [], "/wt-root").cwd).toBe(path.join("/wt-root", "hl", "<item>-<step>", "app"));
  });

  it("runs the setup command with the project's variables, and reports a failure", { timeout: 30_000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-setup-"));
    try {
      const ok = await runSetup(`node -e "require('fs').writeFileSync('out.txt', process.env.GREETING)"`, dir, { GREETING: "hi" });
      expect(ok.ok).toBe(true);
      expect(fs.readFileSync(path.join(dir, "out.txt"), "utf8")).toBe("hi");
      const bad = await runSetup(`node -e "console.error('nope'); process.exit(3)"`, dir, {});
      expect(bad).toMatchObject({ ok: false, output: "nope" });
      const leak = await runSetup(`node -e "console.log('key=' + process.env.KEY)"`, dir, { KEY: "s3cr3t-value" }, { hide: ["s3cr3t-value"] });
      expect(leak.output).toBe("key=[secret]");
      // Only the end of a long output is kept: a secret on the cut leaves no tail.
      const cut = await runSetup(`node -e "console.log(process.env.KEY + 'x'.repeat(7990))"`, dir, { KEY: "s3cr3t-value-that-is-long" }, { hide: ["s3cr3t-value-that-is-long"] });
      expect(cut.output.length).toBeLessThanOrEqual(8010);
      expect(cut.output).not.toMatch(/long|value/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("GitHub in a project", () => {
  const make = (access: string) => {
    const config = github.forPipeline!(github.configSchema!(z).parse({ repos: [{ repo: "org/app" }, { repo: "org/other" }] }), { repos: [{ repo: "org/app", access }], project: "Harbor Lights" });
    return github.create({ id: "github", name: "GitHub", config, secret: async () => undefined, log: () => {}, z, changed: () => {} }) as Awaited<ReturnType<typeof github.create>>;
  };

  it("reaches only the project's repos", async () => {
    const g = await make("merge");
    await expect(g.call("list_prs", { repo: "org/other" })).rejects.toThrow(/"org\/other" isn't in the project Harbor Lights \(it has org\/app\)\. Change it in Projects → Settings\./);
  });

  it("refuses PRs and merges the project doesn't allow", async () => {
    const g = await make("push");
    await expect(g.call("create_pr", { repo: "org/app", head: "x", title: "t" })).rejects.toThrow(/lets its steps push in org\/app, and create_pr needs open PR/);
    await expect(g.call("merge_pr", { ref: "org/app#3" })).rejects.toThrow(/merge_pr needs merge/);
  });
});

// ── in the engine ──

let gh: FakeGitHub;
let runs: ProviderRunRequest[];
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
beforeEach(() => {
  runs = [];
  gh = new FakeGitHub("bot");
  setGitHubFactoryForTests(() => gh.asGitHub());
});
afterEach(() => {
  setGitHubFactoryForTests(null);
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const ai = defineProvider({
  kind: "provider",
  type: "fake-ai",
  title: "Fake AI",
  create: () => ({
    ask: async () => ({ value: {} }),
    run: async (req) => {
      runs.push(req);
      if (req.scratchDir) fs.writeFileSync(path.join(req.scratchDir, "notes.md"), "notes");
      if (req.prompt.includes("Only read")) return { text: `Read it. ${"Found this. ".repeat(300)}The end.`, sessionId: req.sessionId };
      fs.appendFileSync(path.join(req.cwd, "fix.txt"), "fix\n");
      return { text: "Fixed it.", sessionId: req.sessionId };
    },
  }),
});

const chat = defineConnector({
  kind: "connector",
  type: "chat",
  title: "Chat",
  intakeQuery: (z) => z.object({}),
  create: () => ({ tools: () => [], call: async () => ({}), intake: { poll: async () => ({ items: [{ ref: "m1", title: "hello" }], cursor: null }) } }),
});

async function setup() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-pws-"));
  dirs.push(home);
  const origin = path.join(home, "origin.git");
  const checkout = path.join(home, "app");
  git(home, "init", "--bare", "-b", "main", origin);
  git(home, "clone", "-q", origin, checkout);
  git(checkout, "config", "user.email", "test@example.test");
  git(checkout, "config", "user.name", "Test");
  fs.writeFileSync(path.join(checkout, "README.md"), "App\n");
  git(checkout, "add", "-A");
  git(checkout, "commit", "-qm", "start");
  git(checkout, "push", "-q", "origin", "HEAD:main");
  for (const d of ["art", "notes", "wt"]) fs.mkdirSync(path.join(home, d));

  const db = new DatabaseSync(path.join(home, "night-shift.db"));
  dbs.push(db);
  const reg = new Registry();
  for (const m of [github, ai, chat]) reg.register(m);
  const clock = { now: new Date(2026, 5, 1, 9, 0, 0).getTime() };
  const secrets = new MemorySecrets();
  const e = new Engine({ db, home, registry: reg, secrets, clock: () => clock.now });
  const table = engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} });
  const call = async (cmd: string, args: unknown = {}) => {
    const r = await dispatch(table, cmd, args, { origin: "cli" });
    if (!r.ok) throw new Error(`${cmd}: ${r.error.message}`);
    return r.result as any;
  };
  const settle = async (rounds = 8) => {
    for (let i = 0; i < rounds; i++) {
      clock.now += 61_000;
      e.tick();
      await e.idle();
    }
  };
  await call("connector.put", { config: { id: "github", name: "GitHub", type: "github", config: {}, enabled: true } });
  await call("connector.put", { config: { id: "chat", name: "Chat", type: "chat", config: {}, enabled: true } });
  await call("provider.put", { config: { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true } });
  const workspace = (over: Record<string, unknown> = {}) => ({
    repos: [{ connector: "github", repo: "org/app", access: "branch", path: checkout, defaultBranch: "main" }],
    folders: [{ path: path.join(home, "art") }, { path: path.join(home, "notes"), write: true }],
    worktrees: { where: "folder", folder: path.join(home, "wt"), branchPrefix: "ns/", setup: `node -e "require('fs').writeFileSync('setup.txt', process.env.MODE + ':' + process.env.TOKEN)"` },
    env: { MODE: "test" },
    shell: ["npm test:*"],
    ...over,
  });
  await call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: workspace() } });
  await call("secret.set", { scope: "project", id: "hl", name: "TOKEN", value: "s3cret" });
  await call(
    "pipeline.put",
    {
      config: PipelineConfig.parse({
        id: "fix",
        name: "Fix",
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: [
          { id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "github", repo: "org/app" } },
          { id: "push", name: "Push", kind: "action", function: "git-push" },
        ],
        edges: [{ from: "in", to: "build" }, { from: "build", to: "push" }],
      }),
    },
  );
  return { home, checkout, e, s: e.store, call, settle, workspace };
}

// Real git and worktrees: up to ~10 s a test on a CI runner, and more when it's busy, so these use
// the suite's timeout rather than a tighter one of their own.
describe("a project's workspace in the engine", () => {
  it("makes the worktree where the project says, runs its setup, and starts the agent with its folders, variables and shell commands", async () => {
    const t = await setup();
    const id = t.e.testItem("fix", undefined, { title: "Loot dupe" });
    await t.settle();
    const [run] = runs;
    expect(run).toBeDefined();
    expect(path.dirname(path.dirname(run!.cwd))).toBe(path.join(t.home, "wt"));
    expect(fs.readFileSync(path.join(run!.cwd, "setup.txt"), "utf8")).toBe("test:s3cret");
    expect(git(run!.cwd, "rev-parse", "--abbrev-ref", "HEAD")).toMatch(/^ns\/\d+-test-loot-dupe$/);
    expect(run!.env).toEqual({ MODE: "test", TOKEN: "s3cret" });
    expect(run!.addDirs).toEqual([path.join(t.home, "art"), path.join(t.home, "notes")]);
    expect(run!.allowedTools).toContain("Bash(npm test:*)");
    expect(run!.allowedTools).toContain("Edit(./**)");
    expect(run!.allowedTools).not.toContain("Edit");
    // Branch only: the push is refused, saying what to change.
    t.e.release({ pipeline: "fix", step: "push" });
    await t.settle(2);
    const needs = t.s.listNeeds({ open: true, workId: id });
    expect(needs.map((n) => n.question).join("\n")).toMatch(/lets its steps branch in org\/app, and push a branch needs push/);
    // The open worktree is listed for the project, and the preview shows secrets by name only.
    expect((await t.call("project.worktrees", { id: "hl" })).map((w: any) => w.dir)).toEqual([run!.cwd]);
    expect((await t.call("project.preview", { id: "hl" })).env).toEqual(["MODE=test", "TOKEN=•••• (secret)"]);
  });

  it("asks when a git step makes no change, sends a written answer back to the agent, and goes on when told to; push then ends the branch", async () => {
    const t = await setup();
    // No setup command: its file would be a change.
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ repos: [{ connector: "github", repo: "org/app", access: "push", path: t.checkout, defaultBranch: "main" }], worktrees: { where: "folder", folder: path.join(t.home, "wt"), branchPrefix: "ns/" } }) } });
    const p = t.s.getConfig("pipeline", "fix")!;
    await t.call("pipeline.put", { config: { ...p, steps: p.steps.map((x: any) => (x.id === "build" ? { ...x, prompt: "Only read the code" } : x)) } });
    const id = t.e.testItem("fix", undefined, { title: "Research" });
    await t.settle();
    const [need] = t.s.listNeeds({ open: true, workId: id });
    expect(need!.question).toMatch(/^Build made no change\. It said: Read it\./);
    expect(need!.question).toMatch(/The end\.$/);
    expect(JSON.parse(need!.choices!)).toEqual(["Go on with no change"]);

    // A written answer reaches the agent, in the same session. Still no change: it asks again.
    await t.call("needs.answer", { id: need!.id, text: "Only read it once more" });
    await t.settle();
    expect(runs.length).toBe(2);
    expect(runs[1]!.sessionId).toBe(runs[0]!.sessionId);
    expect(runs[1]!.resume).toBe(true);
    expect(runs[1]!.prompt).toContain("Only read it once more");
    const [second] = t.s.listNeeds({ open: true, workId: id });
    expect(second!.question).toMatch(/made no change/);

    await t.call("needs.answer", { id: second!.id, choice: "Go on with no change" });
    await t.settle();
    expect(runs.length).toBe(2);
    const open = t.s.listNeeds({ open: true, workId: id }).map((n) => n.question).join("\n");
    expect(open).not.toMatch(/made no change/);
    expect(t.s.timeline(id).map((e: any) => e.text)).toContain("Build → done");

    // With no commit there's nothing to push or open a pull request for: the branch ends at the push and the item is done.
    const branch = git(runs[0]!.cwd, "rev-parse", "--abbrev-ref", "HEAD");
    t.e.release({ pipeline: "fix", step: "push" });
    await t.settle(3);
    expect(t.s.timeline(id).map((e: any) => e.text).join("\n")).toMatch(/Push: nothing to push: ns\/\d+-test-research has no commits that main doesn't have/);
    expect(git(t.checkout, "ls-remote", "origin", branch)).toBe("");
    expect(t.s.work(id)!.stage).toBe("done");
  });

  it("builds after a no-change question when the answer says what to do", async () => {
    const t = await setup();
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ worktrees: { where: "folder", folder: path.join(t.home, "wt"), branchPrefix: "ns/" } }) } });
    const p = t.s.getConfig("pipeline", "fix")!;
    await t.call("pipeline.put", { config: { ...p, steps: p.steps.map((x: any) => (x.id === "build" ? { ...x, prompt: "Only read the code" } : x)) } });
    const id = t.e.testItem("fix", undefined, { title: "Research" });
    await t.settle();
    await t.call("needs.answer", { id: t.s.listNeeds({ open: true, workId: id })[0]!.id, text: "Build option B" });
    await t.settle(3);
    expect(runs.length).toBe(2);
    expect(fs.existsSync(path.join(runs[1]!.cwd, "fix.txt"))).toBe(true);
    expect(git(runs[1]!.cwd, "rev-list", "--count", "origin/main..HEAD")).toBe("1");
    expect(t.s.timeline(id).map((e: any) => e.text)).toContain("Build → done");
  });

  it("reads the project's local checkout with no worktree, writes only in a scratch folder and asks nothing about changes", async () => {
    const t = await setup();
    // Even a project that requires worktrees makes none for a read-only step.
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ repos: [{ connector: "github", repo: "org/app", access: "read", path: t.checkout, defaultBranch: "main" }], worktrees: { where: "folder", folder: path.join(t.home, "wt"), branchPrefix: "ns/", required: true } }) } });
    const p = t.s.getConfig("pipeline", "fix")!;
    await t.call("pipeline.put", {
      config: { ...p, steps: [{ ...p.steps[0], prompt: "Only read the code", workspace: { type: "repo", connector: "github" } }], edges: [{ from: "in", to: "build" }] },
    });
    const id = t.e.testItem("fix", undefined, { title: "Look" });
    await t.settle();
    expect(runs.length).toBe(1);
    const run = runs[0]!;
    expect(run.cwd).toBe(t.checkout);
    // git commands that only look, and Edit/Write only in the scratch folder, outside the repo.
    expect(run.tools).toEqual(expect.arrayContaining(["Read", "Grep", "Edit", "Write", "Bash(git diff:*)", "Bash(git log:*)", "Bash(git show:*)"]));
    const scratch = run.scratchDir!;
    expect(path.relative(t.checkout, scratch).startsWith("..")).toBe(true);
    expect(run.allowedTools.filter((x) => x.startsWith("Edit") || x.startsWith("Write"))).toEqual([`Edit(${rulePath(scratch)}/**)`]);
    expect(run.allowedTools.some((x) => x.includes("npm test"))).toBe(false);
    expect(run.addDirs).toContain(scratch);
    expect(run.writeDirs).toEqual([scratch]);
    expect(fs.readFileSync(path.join(scratch, "notes.md"), "utf8")).toBe("notes");
    expect(fs.readdirSync(path.join(t.home, "wt"))).toEqual([]);
    expect(t.s.listNeeds({ open: true, workId: id })).toEqual([]);
    expect(t.s.timeline(id).map((e: any) => e.text)).toContain("Build → done");
    // Done and cleaned up: the checkout is still there, untouched.
    expect(fs.existsSync(path.join(t.checkout, "README.md"))).toBe(true);
    expect(git(t.checkout, "status", "--porcelain")).toBe("");
    expect(git(t.checkout, "worktree", "list").split("\n").length).toBe(1);
  });

  it("holds a new worktree while the project has its most open", async () => {
    const t = await setup();
    const p = t.s.getConfig("project", "hl")!;
    await t.call("project.put", { config: { ...p, workspace: { ...p.workspace, worktrees: { ...p.workspace!.worktrees, max: 1 } } } });
    const a = t.e.testItem("fix", undefined, { title: "first" });
    const b = t.e.testItem("fix", undefined, { title: "second" });
    await t.settle();
    expect(runs.length).toBe(1);
    const waiting = t.e.runs.branches(runs[0]!.cwd.includes(`${a}-`) ? b : a);
    expect(waiting.some((x) => /Waiting for a worktree: 1 are open in Harbor Lights/.test(x.reason ?? ""))).toBe(true);
  });

  it("an item that waits for a worktree gives its place to the item that holds it", async () => {
    const t = await setup();
    const p = t.s.getConfig("project", "hl")!;
    await t.call("project.put", { config: { ...p, workspace: { ...p.workspace, worktrees: { ...p.workspace!.worktrees, max: 1 } } } });
    const a = t.e.testItem("fix", undefined, { title: "first" });
    await t.settle();
    // The first holds the worktree and has given its place away (it needed you, say). The second takes the only place.
    t.s.update(a, { slot: 0 });
    t.s.putConfig("pipeline", { ...t.s.getConfig("pipeline", "fix")!, maxItems: 1 });
    const b = t.e.testItem("fix", undefined, { title: "second" });
    t.s.update(b, { slot: 1 });
    await t.settle();
    expect(t.e.runs.branches(b).some((x) => /Waiting for a worktree/.test(x.reason ?? ""))).toBe(true);
    expect(t.s.work(b)!.slot).toBe(0);
  });

  it("refuses a connection the project leaves out, and says so before the pipeline starts", async () => {
    const t = await setup();
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id: "watch",
        name: "Watch",
        project: "hl",
        running: false,
        triggers: [{ id: "in", kind: "connector", connector: "chat", intervalSec: 60 }],
        steps: [{ id: "w", name: "Wait", kind: "wait", waitSec: 1 }],
        edges: [{ from: "in", to: "w" }],
      }),
    });
    const problems = await t.call("pipeline.check", { id: "watch" });
    expect(problems.map((x: any) => x.message)).toContain("The project Harbor Lights can't use Chat. Add it to the project in Projects → Settings, or move the pipeline to another project.");
    await expect(t.call("pipeline.start", { id: "watch" })).rejects.toThrow(/can't use Chat/);
    const p = t.s.getConfig("project", "hl")!;
    await t.call("project.put", { config: { ...p, workspace: { ...p.workspace, connectors: ["chat"] } } });
    await t.call("pipeline.start", { id: "watch" });
    await t.settle(2);
    expect(t.s.listWork().filter((w) => w.pipeline === "watch").length).toBe(1);
  });

  it("won't add a repo from a connection that isn't a code host, the same repo twice, or a checkout that isn't a full path", async () => {
    const t = await setup();
    await expect(t.call("project.put", { config: { id: "x", name: "X", workspace: { repos: [{ connector: "chat", repo: "org/nope" }] } } })).rejects.toThrow(/isn't a code connection \(GitHub or Azure DevOps\)/);
    await expect(t.call("project.put", { config: { id: "x", name: "X", workspace: { repos: [{ connector: "github", repo: "org/a" }, { connector: "github", repo: "ORG/a" }] } } })).rejects.toThrow(/in the project twice/);
    await expect(t.call("project.put", { config: { id: "x", name: "X", workspace: { repos: [{ connector: "github", repo: "org/a", path: "rel/dir" }] } } })).rejects.toThrow(/isn't a full path/);
    await t.call("project.put", { config: { id: "x", name: "X", workspace: { repos: [{ connector: "github", repo: "org/any-repo-the-account-reaches" }] } } });
  });

  it("gives every agent run a worktree when the project requires one, shared by the item's steps, and pushes it", async () => {
    const t = await setup();
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ repos: [{ connector: "github", repo: "org/app", access: "push", path: t.checkout, defaultBranch: "main" }], worktrees: { where: "folder", folder: path.join(t.home, "wt"), branchPrefix: "ns/", required: true } }) } });
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id: "plain",
        name: "Plain",
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: [
          { id: "write", name: "Write", kind: "build", mode: "agent", prompt: "Write it" },
          { id: "check", name: "Check", kind: "build", mode: "agent", prompt: "Check it" },
          { id: "push", name: "Push", kind: "action", function: "git-push" },
        ],
        edges: [{ from: "in", to: "write" }, { from: "write", to: "check" }, { from: "check", to: "push" }],
      }),
    });
    const id = t.e.testItem("plain", undefined, { title: "Shared tree" });
    await t.settle();
    expect(runs.length).toBe(2);
    expect(runs[1]!.cwd).toBe(runs[0]!.cwd);
    expect(path.dirname(path.dirname(runs[0]!.cwd))).toBe(path.join(t.home, "wt"));
    const branch = git(runs[0]!.cwd, "rev-parse", "--abbrev-ref", "HEAD");
    expect(branch).toMatch(/^ns\/\d+-test-shared-tree$/);
    expect((await t.call("project.worktrees", { id: "hl" })).filter((w: any) => w.workId === id).length).toBe(1);
    t.e.release({ pipeline: "plain", step: "push" });
    await t.settle(3);
    expect(git(t.checkout, "ls-remote", "origin", branch)).toContain(branch);
  });

  it("takes turns on a shared branch: one item at a time, starting from what the last one pushed, and keeps its commits on cancel unless asked to revert them", async () => {
    const t = await setup();
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ repos: [{ connector: "github", repo: "org/app", access: "push", path: t.checkout, defaultBranch: "main" }], worktrees: { where: "folder", folder: path.join(t.home, "wt") } }) } });
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id: "shared",
        name: "Shared",
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: [
          { id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "github", repo: "org/app", branch: "sdlc/issue-{{data.number}}" } },
          { id: "push", name: "Push", kind: "action", function: "git-push", pauseBefore: true },
        ],
        edges: [{ from: "in", to: "build" }, { from: "build", to: "push" }],
      }),
    });
    const a = t.e.testItem("shared", undefined, { title: "First", data: { number: 7 } });
    const b = t.e.testItem("shared", undefined, { title: "Second", data: { number: 7 } });
    await t.settle();
    // Whichever starts first holds sdlc/issue-7 until it pushes; the other waits for it.
    expect(runs.length).toBe(1);
    const head = git(runs[0]!.cwd, "rev-parse", "--abbrev-ref", "HEAD");
    const first = head === `sdlc/issue-7--${a}` ? a : b;
    const second = first === a ? b : a;
    expect(head).toBe(`sdlc/issue-7--${first}`);
    expect(t.e.runs.branches(second).some((x) => new RegExp(`Waiting for sdlc/issue-7: item #${first} \\(`).test(x.reason ?? ""))).toBe(true);
    t.e.release({ pipeline: "shared", step: "push" });
    await t.settle();
    expect(git(t.checkout, "ls-remote", "origin", "sdlc/issue-7")).toContain("sdlc/issue-7");
    // The second started from the first's push, and pushed on top of it (no force, no new branch).
    expect(runs.length).toBe(2);
    t.e.release({ pipeline: "shared", step: "push" });
    await t.settle();
    git(t.checkout, "fetch", "-q", "origin");
    expect(git(t.checkout, "show", "origin/sdlc/issue-7:fix.txt")).toBe("fix\nfix");
    expect(t.s.work(second)!.stage).toBe("done");
    // The first made the branch (cancelling it would delete it); the second only added commits, kept unless reverted.
    expect(t.e.undoPlan(first)).toMatchObject({ undo: [{ role: "branch" }], optional: [] });
    expect(t.e.undoPlan(second)).toMatchObject({ undo: [], optional: [{ role: "commits", summary: "Revert the commits it pushed to sdlc/issue-7" }] });
  });

  it("reverts the commits an item pushed to a shared branch when it's cancelled with revert", async () => {
    const t = await setup();
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ repos: [{ connector: "github", repo: "org/app", access: "push", path: t.checkout, defaultBranch: "main" }], worktrees: { where: "folder", folder: path.join(t.home, "wt") } }) } });
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id: "shared",
        name: "Shared",
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: [
          { id: "build", name: "Build", kind: "build", mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "github", repo: "org/app", branch: "sdlc/issue-{{data.number}}" } },
          { id: "push", name: "Push", kind: "action", function: "git-push" },
          { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] },
        ],
        edges: [{ from: "in", to: "build" }, { from: "build", to: "push" }, { from: "push", to: "check" }],
      }),
    });
    const a = t.e.testItem("shared", undefined, { title: "First", data: { number: 8 } });
    await t.settle();
    t.e.release({ pipeline: "shared", step: "push" });
    await t.settle();
    const b = t.e.testItem("shared", undefined, { title: "Second", data: { number: 8 } });
    await t.settle();
    t.e.release({ pipeline: "shared", step: "push" });
    await t.settle();
    git(t.checkout, "fetch", "-q", "origin");
    expect(git(t.checkout, "show", "origin/sdlc/issue-8:fix.txt")).toBe("fix\nfix");
    // The first item, which made the branch, is still waiting at Check; only the second's commits are reverted.
    t.e.cancel(b, { revert: true });
    await t.settle();
    git(t.checkout, "fetch", "-q", "origin");
    expect(git(t.checkout, "show", "origin/sdlc/issue-8:fix.txt")).toBe("fix");
    expect(git(t.checkout, "log", "-1", "--format=%s", "origin/sdlc/issue-8")).toMatch(/^Revert /);
    expect(t.s.work(a)!.stage).not.toBe("cancelled");
  });

  it("cancels the project's other open items for a reference, not itself or finished ones", async () => {
    const t = await setup();
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id: "hold",
        name: "Hold",
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: [{ id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] }],
        edges: [{ from: "in", to: "check" }],
      }),
    });
    const a = t.e.testItem("hold", undefined, { title: "Held" });
    await t.settle();
    const ref = t.s.work(a)!.origin_ref;
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id: "reset",
        name: "Reset",
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "sdlc:reset" }, intervalSec: 3600 }],
        steps: [{ id: "cancel", name: "Cancel all", kind: "action", function: "cancel-items-for-ref", input: { ref: ref.toUpperCase() } }],
        edges: [{ from: "in", to: "cancel" }],
      }),
    });
    const r = t.e.testItem("reset", undefined, { title: "Reset it" });
    await t.settle();
    t.e.release({ pipeline: "reset", step: "cancel" });
    await t.settle();
    expect(t.s.work(a)!.stage).toBe("cancelled");
    expect(t.s.work(r)!.stage).toBe("done");
    expect(JSON.parse(t.s.work(r)!.fields ?? "{}").cancelled).toEqual([a]);
  });

  it("opens several issues at once, and cancelling closes them and cancels the items other pipelines took from them", async () => {
    const t = await setup();
    const hold = (id: string, label: string, steps: Record<string, unknown>[] = []) =>
      t.call("pipeline.put", {
        config: PipelineConfig.parse({
          id,
          name: id,
          project: "hl",
          running: true,
          retries: [],
          triggers: [{ id: "in", kind: "connector", connector: "github", query: { label }, intervalSec: 3600 }],
          steps: [...steps, { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] }],
          edges: [...steps.map((s, i) => ({ from: i ? (steps[i - 1]!.id as string) : "in", to: s.id as string })), { from: (steps.at(-1)?.id as string) ?? "in", to: "check" }],
        }),
      });
    await hold("split", "ready", [
      { id: "make", name: "Make", kind: "action", connector: "github", tool: "create_issues", input: { repo: "org/app", labels: ["stage:next"], issues: "{{parts}}" } },
    ]);
    await hold("next", "stage:next");
    const s = t.e.testItem("split", undefined, { title: "Big one", fields: { parts: [{ title: "Part A", body: "a" }, { title: "Part B", labels: ["bug"] }] } });
    await t.settle();
    t.e.release({ pipeline: "split", step: "make" });
    await t.settle();
    const made = [...gh.issues.values()].filter((i) => i.title.startsWith("Part "));
    expect(made.map((i) => [i.title, i.labels])).toEqual([
      ["Part A", ["stage:next"]],
      ["Part B", ["stage:next", "bug"]],
    ]);
    const refs = made.map((i) => `${i.repo}#${i.number}`);
    expect(JSON.parse(t.s.work(s)!.links).filter((l: any) => l.made).map((l: any) => l.ref)).toEqual(refs);

    await t.e.checkNow("next");
    await t.settle();
    const taken = t.s.listWork({ pipeline: "next" });
    expect(taken.map((x) => x.origin_ref).sort()).toEqual([...refs].sort());
    // One is done already: it's kept, and said so.
    const [open, done] = taken;
    t.s.update(done!.id, { stage: "done" });
    expect(t.e.undoPlan(s)).toMatchObject({ cascade: [{ id: open!.id }], kept: [{ id: done!.id }] });

    t.e.cancel(s);
    await t.settle();
    expect(made.map((i) => i.state)).toEqual(["closed", "closed"]);
    expect(t.s.work(open!.id)!.stage).toBe("cancelled");
    expect(t.s.work(done!.id)!.stage).toBe("done");

    // A check that still finds one (it was closed after the search ran) doesn't take it in again.
    made[0]!.state = "open";
    t.s.db.prepare("DELETE FROM seen WHERE pipeline = 'next'").run();
    await t.e.checkNow("next");
    await t.settle();
    expect(t.s.listWork({ pipeline: "next" })).toHaveLength(2);
  });

  it("cancels an item whose pipeline was deleted in its project: labels it added come off and items from what it made are cancelled", async () => {
    const t = await setup();
    const hold = (id: string, label: string, steps: Record<string, unknown>[] = []) =>
      t.call("pipeline.put", {
        config: PipelineConfig.parse({
          id,
          name: id,
          project: "hl",
          running: true,
          retries: [],
          triggers: [{ id: "in", kind: "connector", connector: "github", query: { label }, intervalSec: 3600 }],
          steps: [...steps, { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] }],
          edges: [...steps.map((s, i) => ({ from: i ? (steps[i - 1]!.id as string) : "in", to: s.id as string })), { from: (steps.at(-1)?.id as string) ?? "in", to: "check" }],
        }),
      });
    gh.addIssue("org/app", 900, { labels: ["ai-ready"] });
    await hold("split", "ready", [
      { id: "lock", name: "Add running", kind: "action", connector: "github", tool: "add_labels", input: { ref: "org/app#900", labels: ["ai-ready", "sdlc:running"] } },
      { id: "make", name: "Make", kind: "action", connector: "github", tool: "create_issues", input: { repo: "org/app", labels: ["stage:next"], issues: "{{parts}}" } },
    ]);
    await hold("next", "stage:next");
    const s = t.e.testItem("split", undefined, { title: "Big one", fields: { parts: [{ title: "Part A", body: "a" }] } });
    await t.settle();
    t.e.release({ pipeline: "split", step: "lock" });
    await t.settle();
    t.e.release({ pipeline: "split", step: "make" });
    await t.settle();
    expect(gh.issues.get("org/app#900")!.labels).toEqual(["ai-ready", "sdlc:running"]);
    await t.e.checkNow("next");
    await t.settle();
    const [next] = t.s.listWork({ pipeline: "next" });
    expect(next).toBeDefined();

    await t.call("pipeline.remove", { id: "split" });
    expect(t.e.undoPlan(s)).toMatchObject({ pipelineGone: true, cascade: [{ id: next!.id }], undo: [{ summary: "Remove label sdlc:running from org/app#900" }, expect.anything()] });
    expect(() => t.e.cancel(s, { again: true })).toThrow(/was deleted, so it can't run again/);
    t.e.cancel(s);
    await t.settle();
    expect(gh.issues.get("org/app#900")!.labels).toEqual(["ai-ready"]);
    expect([...gh.issues.values()].find((i) => i.title === "Part A")!.state).toBe("closed");
    expect(t.s.work(next!.id)!.stage).toBe("cancelled");
  });

  it("opens issues from a list field: each part as JSON text, or plain text with its title on the first line", async () => {
    const t = await setup();
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id: "split",
        name: "split",
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: [{ id: "make", name: "Make", kind: "action", connector: "github", tool: "create_issues", input: { repo: "org/app", issues: "{{parts}}" } }],
        edges: [{ from: "in", to: "make" }],
      }),
    });
    // A `list` field holds text only, so an AI that writes {title, body} parts writes them as JSON text.
    t.e.testItem("split", undefined, { title: "Big one", fields: { parts: [JSON.stringify({ title: "Part A", body: "Split from #1.\n\na" }), "Part B\n\nbody b"] } });
    await t.settle();
    t.e.release({ pipeline: "split", step: "make" });
    await t.settle();
    const made = [...gh.issues.values()].filter((i) => i.title.startsWith("Part "));
    expect(made.map((i) => [i.title, i.body])).toEqual([
      ["Part A", "Split from #1.\n\na"],
      ["Part B", "body b"],
    ]);
  });

  it("closes the issues it opened when one of several fails", async () => {
    const g = github.create({
      id: "github",
      name: "GitHub",
      config: github.forPipeline!(github.configSchema!(z).parse({ repos: [{ repo: "org/app" }] }), { repos: [{ repo: "org/app", access: "read" }], project: "Harbor Lights" }),
      secret: async () => undefined,
      log: () => {},
      z,
      changed: () => {},
    }) as Awaited<ReturnType<typeof github.create>>;
    const real = gh.asGitHub();
    let n = 0;
    setGitHubFactoryForTests(() => ({ ...real, createIssue: async (repo: string, o: any) => (++n === 2 ? Promise.reject(new Error("label not allowed")) : real.createIssue(repo, o)) }) as any);
    await expect((await g).call("create_issues", { repo: "org/app", issues: [{ title: "One" }, { title: "Two" }] })).rejects.toThrow(/couldn't open number 2 \("Two"\): label not allowed\. Closed again: org\/app#\d+\./);
    expect([...gh.issues.values()].find((i) => i.title === "One")!.state).toBe("closed");
  });

  /** A pipeline whose agent steps share sdlc/issue-{data.number}, with the given steps after the trigger, in a line. */
  const sharedLine = async (t: Awaited<ReturnType<typeof setup>>, id: string, steps: Record<string, unknown>[], branch = "sdlc/issue-{{data.number}}") => {
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ repos: [{ connector: "github", repo: "org/app", access: "push", path: t.checkout, defaultBranch: "main" }], worktrees: { where: "folder", folder: path.join(t.home, "wt") } }) } });
    const full = steps.map((x) => (x.kind === "build" ? { mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "github", repo: "org/app", branch }, ...x } : x));
    await t.call("pipeline.put", {
      config: PipelineConfig.parse({
        id,
        name: id,
        project: "hl",
        running: true,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
        steps: full,
        edges: full.map((x, i) => ({ from: i ? (full[i - 1]!.id as string) : "in", to: x.id as string })),
      }),
    });
  };
  const releaseAll = async (t: Awaited<ReturnType<typeof setup>>, pipeline: string, steps: string[]) => {
    for (const step of steps) (t.e.release({ pipeline, step }), await t.settle());
  };
  const remote = (t: Awaited<ReturnType<typeof setup>>, branch: string) => git(t.checkout, "ls-remote", "origin", `refs/heads/${branch}`).split(/\s+/)[0] ?? "";

  it("starts a shared branch from the default branch again once it's deleted, even with a stale tracking ref", async () => {
    const t = await setup();
    await sharedLine(t, "s", [
      { id: "build", name: "Build", kind: "build" },
      { id: "push", name: "Push", kind: "action", function: "git-push" },
    ]);
    t.e.testItem("s", undefined, { title: "First", data: { number: 9 } });
    await t.settle();
    await releaseAll(t, "s", ["push"]);
    expect(remote(t, "sdlc/issue-9")).not.toBe("");
    // Deleted from another clone: the checkout still has refs/remotes/origin/sdlc/issue-9.
    const other = path.join(t.home, "other");
    git(t.home, "clone", "-q", path.join(t.home, "origin.git"), other);
    git(other, "push", "-q", "origin", "--delete", "sdlc/issue-9");
    expect(git(t.checkout, "rev-parse", "--verify", "--quiet", "refs/remotes/origin/sdlc/issue-9")).not.toBe("");
    const b = t.e.testItem("s", undefined, { title: "Again", data: { number: 9 } });
    await t.settle();
    await releaseAll(t, "s", ["push"]);
    git(t.checkout, "fetch", "-q", "origin");
    expect(git(t.checkout, "show", "origin/sdlc/issue-9:fix.txt")).toBe("fix");
    // It made the branch this time, so it's the one cancelling would delete.
    expect(t.e.undoPlan(b).undo).toMatchObject([{ role: "branch" }]);
  });

  it("makes a released shared worktree again on Retry from, when a folder was left at its place", async () => {
    const t = await setup();
    await sharedLine(t, "s", [
      { id: "build", name: "Build", kind: "build" },
      { id: "push", name: "Push", kind: "action", function: "git-push" },
      { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] },
    ]);
    const a = t.e.testItem("s", undefined, { title: "Left over", data: { number: 11 } });
    await t.settle();
    await releaseAll(t, "s", ["push"]);
    const made = () => t.s.timeline(a).filter((e: any) => e.text.startsWith("Build: made a worktree for sdlc/issue-11 at "));
    const dir = made()[0]!.text.replace(/^Build: made a worktree for sdlc\/issue-11 at /, "").replace(/ \(a shared branch.*$/, "");
    expect(fs.existsSync(path.join(dir, ".git"))).toBe(false);
    // Something still running wrote into the place after the push let the worktree go.
    fs.mkdirSync(path.join(dir, "ai-work", "native-density"), { recursive: true });
    t.e.retryFrom(a, { step: "build" });
    await t.settle();
    await releaseAll(t, "s", ["push"]);
    expect(made()).toHaveLength(2);
    git(t.checkout, "fetch", "-q", "origin");
    // The second build worked on the branch as pushed, not in an empty folder.
    expect(git(t.checkout, "show", "origin/sdlc/issue-11:fix.txt")).toBe("fix\nfix");
  });

  it("lets the same item take its shared branch again after a push, and deletes it on cancel while nobody else pushed", async () => {
    const t = await setup();
    await sharedLine(t, "s", [
      { id: "build", name: "Build", kind: "build" },
      { id: "push", name: "Push", kind: "action", function: "git-push" },
      { id: "build2", name: "Build again", kind: "build" },
      { id: "push2", name: "Push again", kind: "action", function: "git-push" },
      { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] },
    ]);
    const a = t.e.testItem("s", undefined, { title: "Twice", data: { number: 10 } });
    await t.settle();
    await releaseAll(t, "s", ["push", "push2"]);
    git(t.checkout, "fetch", "-q", "origin");
    expect(git(t.checkout, "show", "origin/sdlc/issue-10:fix.txt")).toBe("fix\nfix");
    expect(runs.length).toBe(2);
    expect(t.e.undoPlan(a)).toMatchObject({ undo: [{ role: "branch" }], optional: [] });
    t.e.cancel(a);
    await t.settle();
    // Still at its own last push, so the branch is deleted (through the connection: a fake here).
    expect(t.s.timeline(a).map((e: any) => e.text)).toContain("Undone: Delete branch sdlc/issue-10 in org/app (if nobody else pushed to it since)");
  });

  it("keeps a shared branch when the item that made it is cancelled after someone else pushed to it", async () => {
    const t = await setup();
    await sharedLine(t, "s", [
      { id: "build", name: "Build", kind: "build" },
      { id: "push", name: "Push", kind: "action", function: "git-push" },
      { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] },
    ]);
    const a = t.e.testItem("s", undefined, { title: "Maker", data: { number: 11 } });
    await t.settle();
    await releaseAll(t, "s", ["push"]);
    t.e.testItem("s", undefined, { title: "Adder", data: { number: 11 } });
    await t.settle();
    await releaseAll(t, "s", ["push"]);
    const head = remote(t, "sdlc/issue-11");
    t.e.cancel(a);
    await t.settle();
    expect(remote(t, "sdlc/issue-11")).toBe(head);
    expect(t.s.timeline(a).map((e: any) => e.text).join("\n")).toMatch(/Kept sdlc\/issue-11: others pushed to it after this item/);
  });

  it("keeps a branch of its own too when someone else pushed to it, and follows its own later pushes", async () => {
    const t = await setup();
    await sharedLine(
      t,
      "s",
      [
        { id: "build", name: "Build", kind: "build" },
        { id: "push", name: "Push", kind: "action", function: "git-push" },
        { id: "build2", name: "Build again", kind: "build", workspace: { type: "git", connector: "github", repo: "org/app" } },
        { id: "push2", name: "Push again", kind: "action", function: "git-push" },
        { id: "check", name: "Check", kind: "ask", question: "OK?", outputs: ["ok"] },
      ],
      undefined,
    );
    // No shared branch: each item gets its own.
    const cfg = (await t.call("pipeline.show", { id: "s" })) as any;
    for (const x of cfg.steps) if (x.workspace) delete x.workspace.branch;
    await t.call("pipeline.put", { config: cfg });
    const [a, b] = [t.e.testItem("s", undefined, { title: "One", data: { number: 12 } }), t.e.testItem("s", undefined, { title: "Two", data: { number: 13 } })];
    await t.settle();
    await releaseAll(t, "s", ["push", "push2"]);
    const branchOf = (id: number) => (t.s.view(t.s.work(id)!).links.find((l: any) => l.role === "branch") as any).ref.split("@")[1] as string;
    // Somebody else's commit on b's branch.
    git(t.checkout, "fetch", "-q", "origin");
    const theirs = git(t.checkout, "commit-tree", `origin/${branchOf(b)}^{tree}`, "-p", `origin/${branchOf(b)}`, "-m", "mine").trim();
    git(t.checkout, "push", "-q", "origin", `${theirs}:refs/heads/${branchOf(b)}`);
    for (const id of [a, b]) t.e.cancel(id);
    await t.settle();
    const said = (id: number) => t.s.timeline(id).map((e: any) => e.text).join("\n");
    expect(said(a)).toContain(`Undone: Delete branch ${branchOf(a)} in org/app`);
    expect(said(b)).toContain(`Kept ${branchOf(b)}: others pushed to it`);
    expect(said(b)).not.toContain("Undone: Delete branch");
  });

  it("never lets a shared branch be the default branch", async () => {
    const t = await setup();
    await sharedLine(t, "s", [{ id: "build", name: "Build", kind: "build" }], "main");
    const a = t.e.testItem("s", undefined, { title: "Danger", data: { number: 1 } });
    await t.settle();
    expect(runs.length).toBe(0);
    expect(JSON.stringify(t.s.view(t.s.work(a)!))).toMatch(/the default branch of org\/app: agents never work on it directly/);
  });

  it("makes a shared branch's name only from plain fields", async () => {
    const { branchFromTemplate } = await import("../src/core/git-workspace.js");
    const fields: Record<string, unknown> = { data: { number: 12, title: "Fix it; rm -rf", repo: "org/app" } };
    const value = (p: string[]) => p.reduce<any>((o, k) => o?.[k], fields);
    expect(branchFromTemplate("sdlc/issue-{{data.number}}", value)).toBe("sdlc/issue-12");
    expect(() => branchFromTemplate("sdlc/{{data.title}}", value)).toThrow(/needs \{\{data.title\}\} to be a number or a plain word/);
    expect(() => branchFromTemplate("sdlc/{{data.repo}}", value)).toThrow(/plain word/);
    expect(() => branchFromTemplate("sdlc/{{data.missing}}", value)).toThrow(/it is empty/);
  });

  it("lets a plain agent step work in the worktree a git step made, when the project requires one", async () => {
    const t = await setup();
    const p = t.s.getConfig("project", "hl")!;
    await t.call("project.put", { config: { ...p, workspace: { ...p.workspace, worktrees: { ...p.workspace!.worktrees, required: true } } } });
    const g = t.s.getConfig("pipeline", "fix")!;
    await t.call("pipeline.put", {
      config: {
        ...g,
        steps: [g.steps[0], { id: "review", name: "Review", kind: "build", mode: "agent", prompt: "Review it" }],
        edges: [{ from: "in", to: "build" }, { from: "build", to: "review" }],
      },
    });
    t.e.testItem("fix", undefined, { title: "Mixed" });
    await t.settle();
    expect(runs.length).toBe(2);
    expect(runs[1]!.cwd).toBe(runs[0]!.cwd);
  });

  it("says before it starts that a project requiring worktrees needs a repo", async () => {
    const t = await setup();
    await t.call("project.put", { config: { id: "hl", name: "Harbor Lights", workspace: t.workspace({ repos: [], connectors: ["github"], worktrees: { required: true } }) } });
    const problems = await t.call("pipeline.check", { id: "fix" });
    expect(problems.map((x: any) => x.message)).toContain("Harbor Lights requires a worktree for every agent run, and has no repos. Add one in Projects → Settings → Code.");
  });

  it("tries a worktree: made where the project's go, setup run, then removed", async () => {
    const t = await setup();
    const r = await t.call("project.try-worktree", { id: "hl", repo: "org/app" });
    expect(r.ok).toBe(true);
    expect(r.dir.startsWith(path.join(t.home, "wt"))).toBe(true);
    expect(fs.existsSync(r.dir)).toBe(false);
    // Only the main checkout is left (not a substring check: the temp folder's random name can contain "wt").
    expect(git(t.checkout, "worktree", "list").split("\n")).toHaveLength(1);
  });
});

describe("moving a GitHub connection's old repo list to projects", () => {
  it("fills in checkouts, gives boundary-less projects one, puts loose pipelines in a project, and empties the connection", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-mig-"));
    dirs.push(home);
    const db = new DatabaseSync(path.join(home, "night-shift.db"));
    dbs.push(db);
    const reg = new Registry();
    for (const m of [github, ai, chat]) reg.register(m);
    const first = new Engine({ db, home, registry: reg, secrets: new MemorySecrets() });
    const s = first.store;
    s.putConfig("connector", { id: "gh", name: "GitHub", type: "github", enabled: true, config: { token: "gh", repos: [{ repo: "org/lib" }, { repo: "org/app", path: "/code/app", defaultBranch: "dev", default: true }] } });
    s.putConfig("connector", { id: "chat", name: "Chat", type: "chat", enabled: true, config: {} });
    s.putConfig("project", { id: "has", name: "Has", workspace: { repos: [{ connector: "gh", repo: "org/app", access: "push" }], folders: [], connectors: [], worktrees: { where: "data" }, env: {}, shell: [] } });
    s.putConfig("project", { id: "bare", name: "Bare" });
    const pipe = (id: string, project?: string) =>
      s.putConfig("pipeline", PipelineConfig.parse({ id, name: id, ...(project ? { project } : {}), triggers: [{ id: "in", kind: "connector", connector: "gh", query: { search: "label:bug" } }], steps: [{ id: "m", name: "Merge", kind: "action", connector: "gh", tool: "merge_pr" }, { id: "say", name: "Say", kind: "action", connector: "chat", tool: "send" }], edges: [{ from: "in", to: "m" }] }) as never);
    pipe("in-bare", "bare");
    pipe("loose");

    new Engine({ db, home, registry: reg, secrets: new MemorySecrets() });
    expect(s.getConfig("connector", "gh")!.config).toEqual({ token: "gh" });
    expect(s.getConfig("project", "has")!.workspace!.repos).toEqual([{ connector: "gh", repo: "org/app", access: "push", path: "/code/app", defaultBranch: "dev" }]);
    expect(s.getConfig("project", "bare")!.workspace).toMatchObject({
      repos: [
        { connector: "gh", repo: "org/app", access: "merge", path: "/code/app", defaultBranch: "dev" },
        { connector: "gh", repo: "org/lib", access: "merge" },
      ],
      connectors: ["chat"],
    });
    expect(s.getConfig("pipeline", "loose")!.project).toBe("gh-repos");
    expect(s.getConfig("project", "gh-repos")).toMatchObject({ name: "GitHub repos", workspace: { repos: [{ repo: "org/app" }, { repo: "org/lib" }] } });
    expect(s.getConfig("pipeline", "in-bare")!.project).toBe("bare");
    expect(s.setting("github.checkouts", {})).toEqual({ "org/app": { path: "/code/app", defaultBranch: "dev" } });
  });
});
