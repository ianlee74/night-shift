import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { hasWorktree, prepareGitWorkspace, removeGitWorkspace } from "../src/core/git-workspace.js";

/** A folder left at a removed worktree's place (a process wrote into it afterwards) is not a worktree: real git against temp repos. */

vi.setConfig({ testTimeout: 60_000 });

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
});
