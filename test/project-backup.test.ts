import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { backupFiles, Backups, type BackupState } from "../src/core/backup.js";
import { ProjectConfig } from "../src/core/config.js";
import { Engine } from "../src/core/engine.js";
import { MemorySecrets } from "../src/core/gateway.js";
import { PipelineConfig } from "../src/core/graph.js";
import { Registry } from "../src/core/modules.js";
import { dispatch } from "../src/host/commands.js";
import { engineCommands } from "../src/host/engine-commands.js";
import { defineConnector } from "../src/sdk/index.js";

/** Backing a project up to a Git repo: real git against temp repos, a fake code host for the pull requests. */

vi.setConfig({ testTimeout: 60_000 });

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

const host = { pr: null as null | { url: string }, calls: [] as { tool: string; input: any }[], defaultBranch: "main" };

const codeHost = (type: string) =>
  defineConnector({
    kind: "connector",
    type,
    title: type,
    intakeQuery: (z) => z.object({}),
    codeHost: { repoHint: "owner/name", repoPattern: "[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", issueNoun: "issue" },
    secrets: ["token"],
    create: () => ({
      tools: () => [
        { name: "repo_info", access: "read", description: "info", input: (z) => z.object({ repo: z.string().optional() }) },
        { name: "find_pr", access: "read", description: "find", input: (z) => z.object({ repo: z.string().optional(), branch: z.string() }) },
        { name: "create_pr", access: "write", description: "open", input: (z) => z.object({ repo: z.string().optional(), head: z.string(), base: z.string().optional(), title: z.string(), body: z.string() }) },
      ],
      call: async (tool: string, input: unknown) => {
        host.calls.push({ tool, input });
        if (tool === "repo_info") return { defaultBranch: host.defaultBranch, private: true };
        if (tool === "find_pr") return host.pr;
        host.pr = { url: "https://example.test/pr/1" };
        return { url: host.pr.url, existing: false };
      },
      intake: { poll: async () => ({ items: [], cursor: null }) },
    }),
  });

let cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const c of cleanup.reverse()) await c();
  cleanup = [];
  host.pr = null;
  host.calls = [];
});

async function setup(opts: { type?: string } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ns-backup-"));
  const origin = path.join(home, "origin.git");
  const checkout = path.join(home, "app");
  git(home, "init", "--bare", "--quiet", "--initial-branch=main", origin);
  execFileSync("git", ["clone", "--quiet", origin, checkout]);
  for (const [k, v] of [["user.name", "Ian"], ["user.email", "ian@example.com"], ["commit.gpgsign", "false"]]) git(checkout, "config", k!, v!);
  git(checkout, "checkout", "--quiet", "-B", "main");
  fs.writeFileSync(path.join(checkout, "README.md"), "The repo's own readme\n");
  git(checkout, "add", "-A");
  git(checkout, "commit", "--quiet", "-m", "seed");
  git(checkout, "push", "--quiet", "origin", "main");

  const type = opts.type ?? "host";
  const r = new Registry();
  r.register(codeHost(type));
  const db = new DatabaseSync(path.join(home, "t.db"));
  const pub: { topic: string; data: any }[] = [];
  const e = new Engine({ db, home, registry: r, secrets: new MemorySecrets(), clock: () => Date.UTC(2026, 5, 1, 9, 0, 0), publish: (topic, data) => void pub.push({ topic, data }) });
  cleanup.push(() => (e.backups.close(), db.close(), fs.rmSync(home, { recursive: true, force: true })));
  const table = engineCommands({ engine: e, home, modulesDir: path.join(home, "modules"), reloadModules: async () => {} } as Parameters<typeof engineCommands>[0]);
  const call = async (cmd: string, args: unknown = {}) => {
    const x = await dispatch(table, cmd, args, { origin: "cli" });
    if (!x.ok) throw new Error(x.error.message);
    return x.result as any;
  };
  e.store.putConfig("connector", { id: "gh", name: "Code", type, config: {}, enabled: true });
  const backup = (over: Record<string, unknown> = {}) => ({ connector: "gh", repo: "org/app", path: checkout, delaySec: 3600, ...over });
  const project = (id: string, over: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => call("project.put", { config: { id, name: `Project ${id}`, backup: backup(over), ...extra } });
  const pipeline = (id: string, projectId: string) =>
    e.store.putConfig(
      "pipeline",
      PipelineConfig.parse({
        id,
        name: id,
        project: projectId,
        retries: [],
        triggers: [{ id: "in", kind: "connector", connector: "gh", intervalSec: 60 }],
        steps: [{ id: "s", name: "S", kind: "action", connector: "gh", tool: "find_pr", input: {} }],
        edges: [{ from: "in", to: "s" }],
      }),
    );
  const count = (branch = "main") => Number(git(origin, "rev-list", "--count", branch));
  const show = (rev: string, file: string) => git(origin, "show", `${rev}:${file}`);
  const files = (branch = "main") => git(origin, "ls-tree", "-r", "--name-only", branch).split("\n");
  /** Another person's clone, with one commit ready to push. */
  const other = (file: string) => {
    const c = path.join(home, `other-${file}`);
    execFileSync("git", ["clone", "--quiet", origin, c]);
    for (const [k, v] of [["user.name", "Other"], ["user.email", "o@example.com"], ["commit.gpgsign", "false"]]) git(c, "config", k!, v!);
    fs.writeFileSync(path.join(c, file), "x\n");
    git(c, "add", "-A");
    git(c, "commit", "--quiet", "-m", `foreign ${file}`);
    return c;
  };
  return { e, home, origin, checkout, call, project, pipeline, count, show, files, other, pub, backup };
}

const proj = (over: Record<string, unknown> = {}) => ProjectConfig.parse({ id: "web", name: "Website", ...over });

describe("what a backup writes", () => {
  it("is the same bytes every time, with no secret values and the secret names listed", () => {
    const input = { project: proj(), pipelines: new Map([["b", "yaml: b\n"], ["a", "yaml: a\n"]]), budgets: [{ id: "x", scope: "project", target: "web" }], secretNames: ["Z", "A"] };
    const one = backupFiles(input);
    const two = backupFiles({ ...input, secretNames: ["A", "Z"] });
    expect([...one.keys()]).toEqual(["project.yaml", "pipelines/a.yaml", "pipelines/b.yaml", "README.md"]);
    expect([...one.entries()]).toEqual([...two.entries()]);
    expect(one.get("project.yaml")).toMatch(/name: A[\s\S]*name: Z/);
    expect(one.get("README.md")).toMatch(/Pipelines → New pipeline → Import a file/);
  });

  it("writes each pipeline as an Export document that imports, and never a secret value", async () => {
    const t = await setup();
    await t.call("secret.set", { scope: "connector", id: "gh", name: "token", value: "CONNECTOR-SECRET-VALUE" });
    await t.project("web");
    await t.call("secret.set", { scope: "project", id: "web", name: "KEY", value: "PROJECT-SECRET-VALUE" });
    t.pipeline("triage", "web");
    const r = await t.call("project.backup", { id: "web" });
    expect(r.ok).toBe(true);
    const all = t.files().map((f) => t.show("main", f)).join("\n");
    expect(all).not.toMatch(/SECRET-VALUE/);
    expect(t.files()).toEqual(expect.arrayContaining(["README.md", "night-shift/web/project.yaml", "night-shift/web/pipelines/triage.yaml", "night-shift/web/README.md"]));
    expect(t.show("main", "night-shift/web/project.yaml")).toMatch(/name: KEY/);
    expect(t.show("main", "night-shift/web/pipelines/triage.yaml")).toMatch(/name: token/);
    const dry = await t.call("pipeline.import", { yaml: t.show("main", "night-shift/web/pipelines/triage.yaml").replace(/id: triage$/m, "id: triage-copy"), project: "web", dryRun: true });
    expect(JSON.stringify(dry)).not.toMatch(/"level":"error"/);
  });
});

describe("committing to the branch", () => {
  it("makes one commit marked [no ci] by the checkout's user, and leaves the checkout alone", async () => {
    const t = await setup();
    await t.project("web");
    t.pipeline("triage", "web");
    const head = git(t.checkout, "rev-parse", "HEAD");
    const branch = git(t.checkout, "rev-parse", "--abbrev-ref", "HEAD");
    const r = await t.call("project.backup", { id: "web" });
    expect(r).toMatchObject({ ok: true, branch: "main" });
    expect(t.count()).toBe(2);
    expect(git(t.origin, "log", "-1", "--format=%s|%an <%ae>", "main")).toBe("Night Shift: back up Project web [no ci]|Ian <ian@example.com>");
    expect(git(t.origin, "log", "-1", "--format=%B", "main")).toMatch(/pipelines\/triage\.yaml added/);
    expect(git(t.checkout, "rev-parse", "HEAD")).toBe(head);
    expect(git(t.checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe(branch);
    expect(git(t.checkout, "status", "--porcelain")).toBe("");
    expect(fs.readFileSync(path.join(t.checkout, "README.md"), "utf8")).toBe("The repo's own readme\n");
    expect(t.show("main", "README.md")).toBe("The repo's own readme");
  });

  it("makes no commit when only running toggles or the same project is saved again", async () => {
    const t = await setup();
    await t.project("web");
    t.pipeline("triage", "web");
    await t.call("project.backup", { id: "web" });
    const p = t.e.store.getConfig("pipeline", "triage")!;
    t.e.store.putConfig("pipeline", { ...p, running: !p.running });
    await t.project("web");
    const r = await t.call("project.backup", { id: "web" });
    expect(r).toMatchObject({ ok: true, noChanges: true });
    expect(t.count()).toBe(2);
  });

  it("removes a deleted pipeline's file, moves a moved one, and never touches files outside its folder", async () => {
    const t = await setup();
    await t.project("web");
    await t.project("ops", { folder: "ops-backup" });
    t.pipeline("a", "web");
    t.pipeline("b", "web");
    await t.call("project.backup", { id: "web" });
    await t.call("project.backup", { id: "ops" });
    expect(t.files()).toEqual(expect.arrayContaining(["night-shift/web/pipelines/a.yaml", "night-shift/web/pipelines/b.yaml"]));
    t.e.store.deleteConfig("pipeline", "a");
    const b = t.e.store.getConfig("pipeline", "b")!;
    t.e.store.putConfig("pipeline", { ...b, project: "ops" });
    await t.call("project.backup", { id: "web" });
    await t.call("project.backup", { id: "ops" });
    const f = t.files();
    expect(f).not.toContain("night-shift/web/pipelines/a.yaml");
    expect(f).not.toContain("night-shift/web/pipelines/b.yaml");
    expect(f).toContain("ops-backup/pipelines/b.yaml");
    expect(f).toContain("README.md");
    expect(t.show("main", "README.md")).toBe("The repo's own readme");
  });

  it("lands on top of a commit someone else pushed in between, without force", async () => {
    const t = await setup();
    await t.project("web");
    await t.call("project.backup", { id: "web" });
    const c = t.other("foreign.txt");
    git(c, "pull", "--quiet", "--rebase", "origin", "main");
    // The foreign push lands just before ours, after our fetch. On the remote's side: the checkout's hooks don't run.
    git(c, "push", "--quiet", "origin", "HEAD:refs/heads/foreign");
    const armed = path.join(t.home, "armed").replace(/\\/g, "/");
    fs.writeFileSync(path.join(t.origin, "hooks", "update"), `#!/bin/sh\nif [ -f "${armed}" ]; then rm "${armed}"; git update-ref refs/heads/main refs/heads/foreign; fi\nexit 0\n`, { mode: 0o755 });
    fs.writeFileSync(armed, "");
    await t.project("web", {}, { description: "changed" });
    const r = await t.call("project.backup", { id: "web" });
    expect(r).toMatchObject({ ok: true });
    expect(fs.existsSync(armed)).toBe(false);
    expect(t.files()).toContain("foreign.txt");
    expect(t.show("main", "night-shift/web/project.yaml")).toMatch(/description: changed/);
    expect(git(t.origin, "log", "--format=%s", "main")).toMatch(/foreign foreign\.txt/);
    expect(t.count()).toBe(4);
  });

  it("leaves [no ci] out when asked, and adds ***NO_CI*** for Azure DevOps", async () => {
    const t = await setup();
    await t.project("web", { noCi: false });
    await t.call("project.backup", { id: "web" });
    expect(git(t.origin, "log", "-1", "--format=%s", "main")).toBe("Night Shift: back up Project web");
    const az = await setup({ type: "azure-devops" });
    await az.project("web");
    await az.call("project.backup", { id: "web" });
    expect(git(az.origin, "log", "-1", "--format=%s", "main")).toMatch(/\[no ci\]$/);
    expect(git(az.origin, "log", "-1", "--format=%B", "main")).toMatch(/\*\*\*NO_CI\*\*\*/);
  });

  it("is reported as an error, not thrown, for a folder that isn't a git checkout", async () => {
    const t = await setup();
    const notGit = path.join(t.home, "plain");
    fs.mkdirSync(notGit);
    await t.project("web", { path: notGit });
    const r = await t.call("project.backup", { id: "web" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/isn't a git checkout/);
    expect((await t.call("project.backup-status", { id: "web" })).ok).toBe(false);
  });

  it("works for two projects on the same checkout", async () => {
    const t = await setup();
    await t.project("web");
    await t.project("ops");
    const [a, b] = await Promise.all([t.call("project.backup", { id: "web" }), t.call("project.backup", { id: "ops" })]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    expect(t.files()).toEqual(expect.arrayContaining(["night-shift/web/project.yaml", "night-shift/ops/project.yaml"]));
  });

  it("publishes backup.changed and does not back itself up again", async () => {
    const t = await setup();
    await t.project("web");
    t.pub.length = 0;
    await t.call("project.backup", { id: "web" });
    expect(t.pub.some((p) => p.topic === "backup.changed" && p.data.project === "web" && p.data.ok === true)).toBe(true);
    expect(t.pub.some((p) => p.topic === "config.changed")).toBe(false);
    expect(t.e.backups.pending("web")).toBe(false);
  });
});

describe("opening a pull request", () => {
  it("pushes the backup branch once, adds to it, and starts a new one after a merge, never forcing", async () => {
    const t = await setup();
    await t.project("web", { mode: "pr" });
    const first = await t.call("project.backup", { id: "web" });
    expect(first).toMatchObject({ ok: true, branch: "night-shift/backup-web", prUrl: "https://example.test/pr/1" });
    expect(host.calls.filter((c) => c.tool === "create_pr").length).toBe(1);
    expect(host.calls.find((c) => c.tool === "create_pr")!.input).toMatchObject({ head: "night-shift/backup-web", base: "main", title: "Night Shift: back up Project web [no ci]" });
    expect(t.count("main")).toBe(1);
    expect(t.count("night-shift/backup-web")).toBe(2);

    await t.project("web", { mode: "pr" }, { description: "more" });
    await t.call("project.backup", { id: "web" });
    expect(t.count("night-shift/backup-web")).toBe(3);

    // The PR is merged (squashed, branch kept): main moves on, no PR is open.
    host.pr = null;
    const c = t.other("squash.txt");
    git(c, "push", "--quiet", "origin", "HEAD:main");
    await t.project("web", { mode: "pr" }, { description: "even more" });
    const again = await t.call("project.backup", { id: "web" });
    expect(again.ok).toBe(true);
    expect(again.branch).toBe("night-shift/backup-web-20260601-0900");
    expect(git(t.origin, "branch", "--list").replace(/\s|\*/g, " ")).toMatch(/night-shift\/backup-web-20260601-0900/);
    expect(t.count("night-shift/backup-web")).toBe(3); // the old branch is untouched
    // Each backup asks for its pull request; the host gives back one that is already open.
    expect(host.calls.filter((x) => x.tool === "create_pr").length).toBe(3);
  });

  it("leaves [no ci] out of the title when asked", async () => {
    const t = await setup();
    await t.project("web", { mode: "pr", noCi: false });
    await t.call("project.backup", { id: "web" });
    expect(host.calls.find((c) => c.tool === "create_pr")!.input.title).toBe("Night Shift: back up Project web");
  });
});

describe("when a backup runs", () => {
  const deps = (runner: (p: ProjectConfig) => Promise<BackupState>, store: Engine["store"]) => ({
    store,
    clock: () => 0,
    log: () => {},
    publish: () => {},
    runner,
    stopping: () => false,
    home: "/h",
    dropState: () => {},
  });

  it("makes one backup of three saves inside the wait, and runs projects on one checkout one after the other", async () => {
    vi.useFakeTimers();
    try {
      const t = await setup();
      await t.project("web", { delaySec: 60 });
      await t.project("ops", { delaySec: 60 });
      const log: string[] = [];
      let open = 0;
      let overlapped = false;
      const b = new Backups(
        deps(async (p) => {
          open++;
          overlapped ||= open > 1;
          log.push(p.id);
          await new Promise((r) => setTimeout(r, 5));
          open--;
          return { at: 0, ok: true, changed: [] };
        }, t.e.store),
      );
      b.touched("project", "web");
      await vi.advanceTimersByTimeAsync(30_000);
      b.touched("project", "web");
      await vi.advanceTimersByTimeAsync(30_000);
      b.touched("project", "web");
      expect(b.pending("web")).toBe(true);
      await vi.advanceTimersByTimeAsync(59_000);
      expect(log).toEqual([]);
      b.touched("project", "ops");
      await vi.advanceTimersByTimeAsync(61_000);
      await b.idle();
      expect(log.sort()).toEqual(["ops", "web"]);
      expect(overlapped).toBe(false);
      b.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it("records a failure with its message, and a save never throws because of it", async () => {
    const t = await setup();
    await t.project("web");
    await t.call("project.backup", { id: "web" }); // makes the worktree
    fs.rmSync(path.join(t.home, "origin.git"), { recursive: true, force: true });
    await expect(t.project("web", {}, { description: "x" })).resolves.toBeTruthy();
    const r = await t.call("project.backup", { id: "web" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/git/);
    expect(t.e.store.setting<BackupState | null>("backup.state.web", null)?.ok).toBe(false);
  });

  it("never starts while the engine is stopping", async () => {
    const t = await setup();
    await t.project("web");
    await t.e.shutdown(100);
    t.e.backups.touched("project", "web");
    expect(t.e.backups.pending("web")).toBe(false);
  });
});

describe("saving a backup's settings", () => {
  it("rejects what can't work, in plain words", async () => {
    const t = await setup();
    await expect(t.project("web", { path: "relative/app" })).rejects.toThrow(/isn't a full path/);
    await expect(t.project("web", { folder: "/abs" })).rejects.toThrow(/inside the repo/);
    await expect(t.project("web", { folder: "a/../../b" })).rejects.toThrow(/"\.\."/);
    await expect(t.project("web", { folder: "/" })).rejects.toThrow(/inside the repo|root/);
    await expect(t.project("web", { folder: "." })).rejects.toThrow(/root/);
    await expect(t.project("web", { connector: "nope" })).rejects.toThrow(/doesn't exist/);
    await expect(t.project("web", { branch: "bad..name" })).rejects.toThrow(/isn't a branch name/);
    await expect(t.project("web", { mode: "pr", prBranch: "-x" })).rejects.toThrow(/isn't a branch name/);
  });

  it("rejects two projects on one repo whose folders are the same or nested", async () => {
    const t = await setup();
    await t.project("web", { folder: "night-shift" });
    await expect(t.project("ops", { folder: "night-shift" })).rejects.toThrow(/already backs up to/);
    await expect(t.project("ops", { folder: "night-shift/x" })).rejects.toThrow(/already backs up to/);
    await expect(t.project("ops", { folder: "other" })).resolves.toBeTruthy();
    await expect(t.project("web", { folder: "night-shift" })).resolves.toBeTruthy(); // itself
  });

  it("saves a path that isn't a checkout; the backup reports it", async () => {
    const t = await setup();
    await expect(t.project("web", { path: path.join(t.home, "nowhere") })).resolves.toBeTruthy();
  });
});
