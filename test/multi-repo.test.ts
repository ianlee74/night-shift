import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import type { GitWorkspace } from "../src/core/git-workspace.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { branchInOther, joinTools, otherRepos, repoSetAccess, repoSetNote, type RepoSet } from "../src/core/multi-repo.js";
import { defineProvider, type ProviderRunRequest } from "../src/sdk/index.js";
import github from "../src/connectors/github.js";
import { setGitHubFactoryForTests } from "../src/github/client.js";
import { FakeGitHub } from "./github/fakes.js";

/** One item that changes several of its project's repos: add_repo, what each run may do, push, cancel and clean-up. */

const repo = (name: string, over: Record<string, unknown> = {}) => ({ connector: "github", repo: name, access: "pr", path: path.resolve("/co", name), ...over });
const project = (repos: unknown[]) => ProjectConfig.parse({ id: "p", name: "P", workspace: { repos } });
const root = path.resolve("/wt/1-build");
const home = (over: Partial<GitWorkspace> = {}): GitWorkspace => ({ repo: "org/game", connector: "github", branch: "ns/1-x", base: "main", dir: path.join(root, "game"), checkout: path.resolve("/co/org/game"), ...over });
const slashed = (p: string) => p.replace(/\\/g, "/");

describe("which repos a run may add", () => {
  it("is the project's others that take pull requests and have a checkout, each with its folder", () => {
    const o = otherRepos(project([repo("org/game"), repo("org/content"), repo("org/docs", { access: "read" }), repo("org/far", { path: undefined })]), home(), root);
    expect(o.map((x) => [x.repo, x.can, path.basename(x.dir)])).toEqual([["org/content", true, "content"], ["org/docs", false, "docs"], ["org/far", false, "far"]]);
    expect(o[1]!.why).toMatch(/read only/);
    expect(o[2]!.why).toMatch(/no local checkout/);
    expect(otherRepos(undefined, home(), root)).toEqual([]);
  });

  it("keeps two owners' repos of one name apart", () => {
    const o = otherRepos(project([repo("org/game"), repo("other/game"), repo("a/lib"), repo("b/lib")]), home(), root);
    expect(o.map((x) => path.basename(x.dir))).toEqual(["other-game", "a-lib", "b-lib"]);
  });

  it("names a shared branch after the repo the work started in, so it can't be the other repo's own issue's", () => {
    expect(branchInOther(home())).toBe("ns/1-x");
    expect(branchInOther(home({ shared: true, branch: "sdlc/issue-12" }))).toBe("sdlc/issue-12-game");
  });

  it("lets a run edit and commit in its worktrees by full path, and only read the checkouts", () => {
    const set: RepoSet = { home: home(), root, others: otherRepos(project([repo("org/game"), repo("org/content"), repo("org/docs", { access: "read" })]), home(), root), have: [], tool: { list: () => [], call: async () => "" } };
    const a = repoSetAccess({ tools: ["Edit", "Bash(git commit:*)"], allowed: ["Bash(git commit:*)", "Bash(npm test:*)", "Edit(./**)"], addDirs: [], writeDirs: [] }, set);
    expect(a.allowed).not.toContain("Edit(./**)");
    expect(a.allowed.filter((x) => x.startsWith("Edit("))).toHaveLength(1);
    const content = slashed(path.join(root, "content"));
    expect(a.allowed).toContain(`Bash(git -C ${content} commit:*)`);
    expect(a.allowed).toContain(`Bash(git -C "${content}" commit:*)`);
    const docs = slashed(path.resolve("/co/org/docs"));
    expect(a.allowed).toContain(`Bash(git -C ${docs} show:*)`);
    expect(a.allowed.filter((x) => x.includes(docs) && x.includes("commit"))).toEqual([]);
    // The checkouts are never added as folders: there the plain git commit rule would reach them.
    expect(a.addDirs).toEqual([root]);
    expect(a.writeDirs).toEqual([root]);
    expect(repoSetNote(set)).toMatch(/call the add_repo tool with its name \(org\/content\).*never ask/);
    expect(repoSetNote(set)).toMatch(/You can't change org\/docs/);
  });

  it("offers two sets of Night Shift's tools as one", async () => {
    const t = (name: string) => ({ list: () => [{ name, description: "", inputSchema: {} }], call: async () => name });
    const j = joinTools([t("a"), null, t("b")])!;
    expect(j.list().map((x) => x.name)).toEqual(["a", "b"]);
    expect(await j.call("b", {})).toBe("b");
    expect(joinTools([null])).toBeNull();
  });
});

let runs: ProviderRunRequest[] = [];
let onRun: (req: ProviderRunRequest, add: (repo: string) => Promise<string>) => Promise<void> = async () => {};
let engine: Engine;
let dirs: string[] = [];
let dbs: DatabaseSync[] = [];
beforeEach(() => {
  runs = [];
  setGitHubFactoryForTests(() => new FakeGitHub("bot").asGitHub());
});
afterEach(() => {
  setGitHubFactoryForTests(null);
  for (const d of dbs) if (d.isOpen) d.close();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  dirs = [];
  dbs = [];
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const write = (dir: string, text = "x\n") => fs.appendFileSync(path.join(dir, "fix.txt"), text);

const ai = defineProvider({
  kind: "provider",
  type: "fake-ai",
  title: "Fake AI",
  create: () => ({
    ask: async () => ({ value: {} }),
    run: async (req) => {
      runs.push(req);
      const token = req.mcpServers.nightshift?.env?.NIGHT_SHIFT_BRIDGE_TOKEN;
      await onRun(req, async (r) => String(await engine.bridges.call(token, "add_repo", { repo: r })));
      return { text: "Did it.", sessionId: req.sessionId };
    },
  }),
});

async function setup(o: { branch?: string; content?: Record<string, unknown>; game?: Record<string, unknown>; max?: number; steps?: Record<string, unknown>[]; bridge?: boolean; prs?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-multi-"));
  dirs.push(dir);
  const co: Record<string, string> = {};
  for (const r of ["game", "content"]) {
    const origin = path.join(dir, `${r}.git`);
    co[r] = path.join(dir, "co", r);
    git(dir, "init", "-q", "--bare", "-b", "main", origin);
    git(dir, "clone", "-q", origin, co[r]!);
    git(co[r]!, "config", "user.email", "test@example.test");
    git(co[r]!, "config", "user.name", "Test");
    fs.writeFileSync(path.join(co[r]!, "README.md"), `${r}\n`);
    git(co[r]!, "add", "-A");
    git(co[r]!, "commit", "-qm", "start");
    git(co[r]!, "push", "-q", "origin", "HEAD:main");
  }
  const db = new DatabaseSync(path.join(dir, "t.db"));
  dbs.push(db);
  const reg = new Registry();
  for (const m of [github, ai]) reg.register(m);
  const clock = { now: Date.now() };
  engine = new Engine({ db, home: dir, registry: reg, secrets: new MemorySecrets(), clock: () => clock.now, ...(o.bridge === false ? {} : { bridge: () => ({ command: "bridge", args: [], env: {} }) }) });
  const s = engine.store;
  s.putConfig("connector", { id: "github", name: "GitHub", type: "github", config: {}, enabled: true });
  s.putConfig("provider", { id: "ai", name: "AI", type: "fake-ai", config: {}, isDefault: true });
  s.putConfig(
    "project",
    ProjectConfig.parse({
      id: "p",
      name: "Game",
      workspace: {
        repos: [repo("org/game", { path: co.game, defaultBranch: "main", ...o.game }), repo("org/content", { path: co.content, defaultBranch: "main", ...o.content })],
        worktrees: { where: "folder", folder: path.join(dir, "wt"), branchPrefix: "ns/", ...(o.max ? { max: o.max } : {}) },
      },
    }),
  );
  const steps = (o.steps ?? [{ id: "build" }, { id: "push", function: "git-push" }, { id: "check", kind: "ask", question: "OK?", outputs: ["ok"] }]).map((x) => ({
    id: x.id as string,
    name: x.id,
    ...(x.function ? { kind: "action" } : x.kind ? {} : { kind: "build", mode: "agent", prompt: "Fix it", workspace: { type: "git", connector: "github", repo: "org/game", ...(o.branch ? { branch: o.branch } : {}) } }),
    ...x,
  }));
  s.putConfig(
    "pipeline",
    PipelineConfig.parse({
      id: "fix",
      name: "Fix",
      project: "p",
      running: true,
      retries: [],
      triggers: [{ id: "in", kind: "connector", connector: "github", query: { label: "ready" }, intervalSec: 3600 }],
      // Agents may add repos only where the pipeline opens the pull requests.
      steps: o.prs === false ? steps : [...steps, { id: "prs", name: "PRs", kind: "action", function: "open-prs", input: { title: "{{title}}" } }],
      edges: steps.map((x, i) => ({ from: i ? steps[i - 1]!.id : "in", to: x.id })),
    }),
  );
  const settle = async (rounds = 5) => {
    for (let i = 0; i < rounds; i++) {
      clock.now += 61_000;
      engine.tick();
      await engine.idle();
    }
  };
  /** Writes of test items wait to be let go: lets each push through. */
  const go = async (...ids: string[]) => {
    await settle();
    for (const step of ids.length ? ids : ["push"]) (engine.release({ pipeline: "fix", step }), await settle());
  };
  const remote = (r: string, branch: string) => git(co[r]!, "ls-remote", "origin", `refs/heads/${branch}`).split(/\s+/)[0] ?? "";
  const branches = (r: string) => git(co[r]!, "ls-remote", "--heads", "origin").split("\n").map((l) => l.replace(/^.*refs\/heads\//, "")).sort();
  const fields = (id: number) => JSON.parse(s.work(id)!.fields ?? "{}");
  const log = (id: number) => s.timeline(id).map((x: any) => x.text).join("\n");
  return { dir, co, e: engine, s, settle, go, remote, branches, fields, log };
}

const treeIn = (said: string) => /ready at (.+?), on/.exec(said)![1]!;

describe("an item that changes several repos", () => {
  it("adds a repo in the middle of a run, asks nothing, and pushes each repo it changed", async () => {
    const t = await setup();
    let dir = "";
    onRun = async (req, add) => {
      dir = treeIn(await add("org/content"));
      expect(path.dirname(path.resolve(dir))).toBe(path.dirname(req.cwd));
      // The same folder when asked again, by short name too.
      expect(treeIn(await add("content"))).toBe(dir);
      write(req.cwd);
      write(dir);
    };
    const id = t.e.testItem("fix", undefined, { title: "Kibble" });
    await t.go();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.allowedTools).toContain("mcp__nightshift__add_repo");
    expect(runs[0]!.addDirs).toContain(path.dirname(runs[0]!.cwd));
    const branch = `ns/${id}-test-kibble`;
    expect(t.branches("game")).toEqual(["main", branch]);
    expect(t.branches("content")).toEqual(["main", branch]);
    expect(t.fields(id)).toMatchObject({ repo: "org/game", branch, changed_repos: [{ repo: "org/game", branch, base: "main" }, { repo: "org/content", branch, base: "main" }] });
    expect(t.s.listNeeds({ open: true, workId: id }).map((n) => n.question)).toEqual(["OK?"]);
    expect(t.log(id)).toMatch(/added org\/content to the work/);
    // Both branches are undone by a cancel, and both worktrees go.
    expect(t.e.undoPlan(id).undo.map((u: any) => u.summary).sort()).toEqual([`Delete branch ${branch} in org/content`, `Delete branch ${branch} in org/game`]);
    expect(t.e.openWorktrees("p").map((x) => [x.repo, x.step]).sort()).toEqual([["org/content", "build"], ["org/game", "build"]]);
    t.e.cancel(id);
    await t.settle();
    expect(t.e.openWorktrees("p")).toEqual([]);
    expect(fs.existsSync(path.dirname(runs[0]!.cwd))).toBe(false);
  });

  it("takes a change in only the other repo as a change, and pushes only that one", async () => {
    const t = await setup();
    onRun = async (_req, add) => write(treeIn(await add("org/content")));
    const id = t.e.testItem("fix", undefined, { title: "Content only" });
    await t.go();
    expect(t.s.listNeeds({ open: true, workId: id }).map((n) => n.question)).toEqual(["OK?"]);
    expect(t.branches("game")).toEqual(["main"]);
    expect(t.branches("content")).toHaveLength(2);
    expect(t.fields(id)).toMatchObject({ repo: "org/content", changed_repos: [{ repo: "org/content" }] });
  });

  it("leaves no branch in a repo it added and didn't change, and still asks when nothing changed anywhere", async () => {
    const t = await setup();
    onRun = async (req, add) => {
      await add("org/content");
      if (runs.length > 1) write(req.cwd);
    };
    const id = t.e.testItem("fix", undefined, { title: "Unused" });
    await t.settle();
    const [n] = t.s.listNeeds({ open: true, workId: id });
    expect(n!.question).toMatch(/made no change/);
    t.e.answer(n!.id, { text: "Do it" });
    await t.go();
    expect(t.branches("content")).toEqual(["main"]);
    expect(t.branches("game")).toHaveLength(2);
    expect(t.log(id)).toMatch(/removed the worktree of org\/content: nothing changed there/);
    expect(t.e.openWorktrees("p").map((x) => x.repo)).toEqual(["org/game"]);
  });

  it("on a shared branch, uses a name of its own in the other repo, and makes both again for a later step", async () => {
    const t = await setup({ branch: "sdlc/issue-{{data.number}}", steps: [{ id: "build" }, { id: "push", function: "git-push" }, { id: "more" }, { id: "push2", function: "git-push" }, { id: "check", kind: "ask", question: "OK?", outputs: ["ok"] }] });
    let dir = "";
    onRun = async (req, add) => {
      if (runs.length === 1) dir = treeIn(await add("org/content"));
      // The second step has it without asking.
      expect(fs.existsSync(dir)).toBe(true);
      write(req.cwd);
      write(dir);
    };
    const id = t.e.testItem("fix", undefined, { title: "Shared", data: { number: 12 } });
    await t.go("push");
    expect(runs).toHaveLength(2);
    expect(runs[1]!.system).toMatch(/You also have worktrees of org\/content at /);
    await t.go("push2");
    expect(t.branches("game")).toEqual(["main", "sdlc/issue-12"]);
    expect(t.branches("content")).toEqual(["main", "sdlc/issue-12-game"]);
    git(t.co.content!, "fetch", "-q", "origin");
    expect(git(t.co.content!, "show", "origin/sdlc/issue-12-game:fix.txt")).toBe("x\nx");
    expect(t.fields(id).changed_repos.map((x: any) => x.repo)).toEqual(["org/game", "org/content"]);
    // Pushed and let go, in both repos.
    expect(t.e.openWorktrees("p")).toEqual([]);
    expect(t.e.undoPlan(id).undo).toHaveLength(2);
    expect(t.e.undoPlan(id).optional).toEqual([]);
  });

  it("builds on a branch an earlier item pushed when the fix is only in the other repo, and a later step commits in the first", async () => {
    const t = await setup({ branch: "sdlc/issue-{{data.number}}", steps: [{ id: "build" }, { id: "record" }, { id: "push", function: "git-push" }] });
    // The spec: a commit in the issue's repo alone.
    onRun = async (req) => write(req.cwd, "spec\n");
    const spec = t.e.testItem("fix", undefined, { title: "Spec", data: { number: 306 } });
    await t.go();
    expect(t.s.work(spec)!.stage).toBe("done");
    const before = t.remote("game", "sdlc/issue-306");
    // The build: only the content repo, then a decision record in the issue's repo.
    runs = [];
    onRun = async (req, add) => write(runs.length === 1 ? treeIn(await add("org/content")) : req.cwd, "built\n");
    const id = t.e.testItem("fix", undefined, { title: "Build", data: { number: 306 } });
    await t.go();
    expect(t.s.listNeeds({ open: true, workId: id })).toEqual([]);
    expect(t.s.work(id)!.stage).toBe("done");
    expect(runs).toHaveLength(2);
    expect(t.remote("game", "sdlc/issue-306")).not.toBe(before);
    expect(t.branches("content")).toEqual(["main", "sdlc/issue-306-game"]);
    expect(t.fields(id)).toMatchObject({ repo: "org/game", branch: "sdlc/issue-306", changed_repos: [{ repo: "org/game", branch: "sdlc/issue-306" }, { repo: "org/content", branch: "sdlc/issue-306-game" }] });
    expect(t.e.openWorktrees("p")).toEqual([]);
  });

  it("pushes the rest on a retry when one repo's push failed, and keeps both in the result", async () => {
    const t = await setup({ branch: "sdlc/issue-{{data.number}}" });
    onRun = async (req, add) => {
      write(req.cwd);
      write(treeIn(await add("org/content")));
    };
    const hook = path.join(t.dir, "content.git", "hooks", "pre-receive");
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(hook, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const id = t.e.testItem("fix", undefined, { title: "Half", data: { number: 5 } });
    await t.go();
    expect(t.branches("game")).toEqual(["main", "sdlc/issue-5"]);
    expect(t.branches("content")).toEqual(["main"]);
    // Nothing is let go until every repo is pushed.
    expect(t.e.openWorktrees("p")).toHaveLength(2);
    fs.rmSync(hook);
    const [n] = t.s.listNeeds({ open: true, workId: id });
    if (n) t.e.answer(n.id, { choice: "Retry" });
    else t.e.retry(id);
    await t.go();
    expect(t.branches("content")).toEqual(["main", "sdlc/issue-5-game"]);
    expect(t.fields(id).changed_repos.map((x: any) => x.repo)).toEqual(["org/game", "org/content"]);
    expect(t.fields(id).repo).toBe("org/game");
  });

  it("refuses a repo the project only reads, and one that isn't in it, changing nothing", async () => {
    const t = await setup({ content: { access: "push" } });
    const said: string[] = [];
    onRun = async (req) => {
      write(req.cwd);
      said.push(req.system ?? "", JSON.stringify(req.mcpServers));
    };
    t.e.testItem("fix", undefined, { title: "No" });
    await t.settle();
    // Opening a pull request there isn't allowed, so there's nothing to add, and no tool.
    expect(said[0]).not.toMatch(/add_repo/);
    expect(said[1]).toBe("{}");

    const u = await setup();
    onRun = async (req, add) => {
      write(req.cwd);
      for (const r of ["org/elsewhere", ""]) await add(r).catch((e: Error) => said.push(e.message));
    };
    u.e.testItem("fix", undefined, { title: "Elsewhere" });
    await u.settle();
    expect(said.slice(2)).toEqual([expect.stringMatching(/isn't another repo of this project/), expect.stringMatching(/isn't another repo of this project/)]);
    expect(u.e.openWorktrees("p").map((x) => x.repo)).toEqual(["org/game"]);
  });

  it("runs a repo's own setup in its worktree, tells the agent when it fails, and runs it again when asked again", async () => {
    const flag = path.join(os.tmpdir(), `ns-setup-${process.pid}-${Date.now()}`);
    const t = await setup({ content: { setup: `node -e "if(!require('fs').existsSync(process.argv[1])){console.error('no tools');process.exit(2)}require('fs').writeFileSync('setup.txt','ok')" "${slashed(flag)}"` } });
    const said: string[] = [];
    let dir = "";
    onRun = async (req, add) => {
      await add("org/content").catch((e: Error) => said.push(e.message));
      fs.writeFileSync(flag, "");
      dir = treeIn(await add("org/content"));
      write(req.cwd);
    };
    t.e.testItem("fix", undefined, { title: "Setup" });
    await t.settle();
    fs.rmSync(flag, { force: true });
    expect(said).toEqual([expect.stringMatching(/The setup command of org\/content failed[\s\S]*no tools/)]);
    expect(fs.readFileSync(path.join(dir, "setup.txt"), "utf8")).toBe("ok");
    expect(fs.existsSync(path.join(runs[0]!.cwd, "setup.txt"))).toBe(false);
  });

  it("counts an item once toward the project's most open worktrees", async () => {
    const t = await setup({ max: 2 });
    onRun = async (req, add) => {
      write(req.cwd);
      write(treeIn(await add("org/content")));
    };
    for (const title of ["one", "two", "three"]) t.e.testItem("fix", undefined, { title });
    await t.settle();
    expect(runs).toHaveLength(2);
    expect(t.e.openWorktrees("p")).toHaveLength(4);
  });

  it("offers no other repos in a pipeline that doesn't open the pull requests", async () => {
    const t = await setup({ prs: false });
    onRun = async (req) => write(req.cwd);
    t.e.testItem("fix", undefined, { title: "Old pipeline" });
    await t.settle();
    expect(runs[0]!.allowedTools).not.toContain("mcp__nightshift__add_repo");
    expect(runs[0]!.allowedTools).toContain("Edit(./**)");
  });

  it("works as before with one repo in the project, or no way to give a run tools", async () => {
    const t = await setup({ bridge: false });
    onRun = async (req) => write(req.cwd);
    t.e.testItem("fix", undefined, { title: "Plain" });
    await t.settle();
    expect(runs[0]!.allowedTools).toContain("Edit(./**)");
    expect(runs[0]!.mcpServers).toEqual({});
    expect(runs[0]!.system).not.toMatch(/several of the project's repos/);
  });
});
