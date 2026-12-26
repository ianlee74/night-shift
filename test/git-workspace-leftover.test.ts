import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { git as ownGit } from "../src/github/exec.js";
import { hasWorktree, prepareGitWorkspace, removeGitWorkspace } from "../src/core/git-workspace.js";

/** A folder left at a removed worktree's place (a process wrote into it afterwards) is not a worktree: real git against temp repos. */

vi.setConfig({ testTimeout: 60_000 });
vi.mock("../src/github/exec.js", async (real) => {
  const m = await real<typeof import("../src/github/exec.js")>();
  return { ...m, git: vi.fn(m.git) };
});

/** An ignored file whose path is over Windows' 260 characters, as a build's output can be. */
function deepFile(dir: string) {
  let d = path.join(dir, "out");
  while (d.length < 300) d = path.join(d, "d".repeat(40));
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "f.txt"), "x");
}

/** A worktree of a repo that ignores out/, in a clone where git doesn't take long paths. */
async function withIgnoredOutput() {
  const { root, clone, info } = repo();
  git(clone, "config", "core.longpaths", "false");
  fs.writeFileSync(path.join(clone, ".gitignore"), "out/\n");
  git(clone, "add", ".gitignore");
  git(clone, "commit", "--quiet", "-m", "ignore out");
  git(clone, "push", "--quiet", "origin", "main");
  const ws = await prepareGitWorkspace({ info, root: path.join(root, "ws"), branch: "nightshift/3-x", existing: false });
  return { ws, clone };
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-leftover-"));
  const origin = path.join(root, "app.git");
  fs.mkdirSync(origin);
  git(origin, "init", "--bare", "--quiet", "--initial-branch=main");
  const clone = path.join(root, "app");
  execFileSync("git", ["clone", "--quiet", origin, clone]);
  for (const [k, v] of [["user.name", "Ian"], ["user.email", "ian@example.com"], ["commit.gpgsign", "false"]]) git(clone, "config", k!, v!);
  git(clone, "checkout", "--quiet", "-B", "main");
  fs.writeFileSync(path.join(clone, "a.txt"), "1\n");
  git(clone, "add", "a.txt");
  git(clone, "commit", "--quiet", "-m", "seed");
  git(clone, "push", "--quiet", "origin", "main");
  return { root, clone, info: { repo: "o/app", short: "app", default: true, path: clone, defaultBranch: "main" } };
}

describe("a leftover folder at a worktree's place", () => {
  it("is not taken for the worktree: it is cleared and the branch checked out there again", async () => {
    const { root, clone, info } = repo();
    const ws = await prepareGitWorkspace({ info, root: path.join(root, "ws"), branch: "sdlc/issue-1", existing: false, shared: { local: "sdlc/issue-1--7" } });
    expect(hasWorktree(ws.dir)).toBe(true);
    fs.writeFileSync(path.join(ws.dir, "b.txt"), "2\n");
    git(ws.dir, "add", "b.txt");
    git(ws.dir, "commit", "--quiet", "-m", "change");
    git(ws.dir, "push", "--quiet", "origin", "HEAD:refs/heads/sdlc/issue-1");
    expect((await removeGitWorkspace(ws)).removed).toBe(true);

    // Something still running writes into the place after the worktree is gone.
    fs.mkdirSync(path.join(ws.dir, "ai-work", "native-density"), { recursive: true });
    expect(fs.existsSync(ws.dir)).toBe(true);
    expect(hasWorktree(ws.dir)).toBe(false);

    const again = await prepareGitWorkspace({ info, root: path.join(root, "ws"), branch: "sdlc/issue-1", existing: true, shared: { local: "sdlc/issue-1--7" } });
    expect(again.dir).toBe(ws.dir);
    expect(hasWorktree(again.dir)).toBe(true);
    expect(fs.readFileSync(path.join(again.dir, "b.txt"), "utf8").trim()).toBe("2");
    expect(fs.existsSync(path.join(again.dir, "ai-work"))).toBe(false);
    expect(git(clone, "worktree", "list")).toContain(path.basename(again.dir));
  });

  it("counts as removed, and is cleared", async () => {
    const { root, info } = repo();
    const ws = await prepareGitWorkspace({ info, root: path.join(root, "ws"), branch: "nightshift/2-x", existing: false });
    await removeGitWorkspace(ws);
    fs.mkdirSync(path.join(ws.dir, "cache"), { recursive: true });
    expect(await removeGitWorkspace(ws)).toEqual({ removed: true, stopped: 0 });
    expect(fs.existsSync(ws.dir)).toBe(false);
  });

  // Only Electron's Node fails on these with fs.rmSync, so under plain Node this can't show that bug coming back.
  it("is cleared when it holds read-only files, such as git's pack files", async () => {
    const { root, info } = repo();
    const o = { info, root: path.join(root, "ws"), branch: "nightshift/4-x", existing: false };
    const ws = await prepareGitWorkspace(o);
    await removeGitWorkspace(ws);
    const pack = path.join(ws.dir, "content", ".git", "objects", "pack", "pack-1.idx");
    fs.mkdirSync(path.dirname(pack), { recursive: true });
    fs.writeFileSync(pack, "x");
    fs.chmodSync(pack, 0o444);
    const again = await prepareGitWorkspace(o);
    expect(hasWorktree(again.dir)).toBe(true);
    expect(fs.existsSync(path.join(again.dir, "content"))).toBe(false);
  });
});

describe("removing a worktree with build output in it", () => {
  it("removes files with very long paths", async () => {
    const { ws, clone } = await withIgnoredOutput();
    deepFile(ws.dir);
    expect(await removeGitWorkspace(ws)).toEqual({ removed: true, stopped: 0 });
    expect(fs.existsSync(ws.dir)).toBe(false);
    expect(git(clone, "worktree", "list").split("\n")).toHaveLength(1);
  });

  it.runIf(process.platform === "win32")("finishes the job when git forgets the worktree but can't delete every file", async () => {
    const { ws } = await withIgnoredOutput();
    deepFile(ws.dir);
    const real = vi.mocked(ownGit).getMockImplementation()!;
    const results: number[] = [];
    vi.mocked(ownGit).mockImplementation(async (args, opts) => {
      if (!args.includes("remove")) return real(args, opts);
      const r = await real(args.filter((a) => a !== "-c" && a !== "core.longpaths=true"), opts);
      results.push(r.code);
      return r;
    });
    try {
      expect(await removeGitWorkspace(ws)).toEqual({ removed: true, stopped: 0 });
    } finally {
      vi.mocked(ownGit).mockImplementation(real);
    }
    expect(results).toHaveLength(1);
    expect(results[0]).not.toBe(0);
    expect(fs.existsSync(ws.dir)).toBe(false);
  });

  it("keeps one with uncommitted work, whole", async () => {
    const { ws } = await withIgnoredOutput();
    deepFile(ws.dir);
    fs.writeFileSync(path.join(ws.dir, "new.txt"), "mine\n");
    const r = await removeGitWorkspace(ws);
    expect(r.removed).toBe(false);
    expect(r.why).toBeTruthy();
    expect(hasWorktree(ws.dir)).toBe(true);
    expect(fs.readFileSync(path.join(ws.dir, "new.txt"), "utf8")).toBe("mine\n");
    expect(fs.existsSync(path.join(ws.dir, "out"))).toBe(true);
  });
});
