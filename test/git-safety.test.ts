import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { aheadOfBase, commitLeftovers, prepareGitWorkspace, pushBranch, removeGitWorkspace, revertPushed, type GitWorkspace } from "../src/core/git-workspace.js";
import { run } from "../src/github/exec.js";
import { addWorktree, removeFolder, removeWorktree } from "../src/github/worktrees.js";

/** Night Shift's own git calls: they run nothing an agent left in a worktree, and lose nobody's files or commits. Real git, temp repos. */

vi.setConfig({ testTimeout: 90_000 });

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const who = (dir: string) => [["user.name", "Ian"], ["user.email", "ian@example.com"], ["commit.gpgsign", "false"]].forEach(([k, v]) => git(dir, "config", k!, v!));
const add = (dir: string, file: string, text = file) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "--quiet", "-m", `add ${file}`);
  return git(dir, "rev-parse", "HEAD");
};

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true, maxRetries: 3 })));

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ns-git-safety-"));
  roots.push(root);
  const origin = path.join(root, "app.git");
  fs.mkdirSync(origin);
  git(origin, "init", "--bare", "--quiet", "--initial-branch=main");
  const clone = path.join(root, "app");
  execFileSync("git", ["clone", "--quiet", origin, clone], { stdio: "ignore" });
  who(clone);
  git(clone, "checkout", "--quiet", "-B", "main");
  fs.writeFileSync(path.join(clone, ".gitignore"), "node_modules/\nnode_modules\n");
  add(clone, "a.txt");
  git(clone, "push", "--quiet", "origin", "main");
  const info = { repo: "o/app", short: "app", default: true, path: clone, defaultBranch: "main" };
  const ws = (branch: string, o: { existing?: boolean; local?: string } = {}) => prepareGitWorkspace({ info, root: path.join(root, "ws"), branch, existing: !!o.existing, ...(o.local ? { shared: { local: o.local } } : {}) });
  /** Another person's clone. */
  const other = () => {
    const dir = path.join(root, `other-${Date.now()}`);
    execFileSync("git", ["clone", "--quiet", origin, dir], { stdio: "ignore" });
    who(dir);
    return dir;
  };
  return { root, origin, clone, ws, other };
}

describe("removing a worktree", () => {
  const outside = (root: string) => {
    const dir = path.join(root, "outside", "pkg");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "keep.txt"), "mine");
    return path.join(root, "outside");
  };

  it("takes out a junction in it without touching what it points at", async () => {
    const { root, ws } = repo();
    const w = await ws("ns/1");
    const target = outside(root);
    fs.symlinkSync(target, path.join(w.dir, "node_modules"), "junction");
    fs.mkdirSync(path.join(w.dir, "sub", "node_modules"), { recursive: true });
    fs.symlinkSync(target, path.join(w.dir, "sub", "node_modules", "deep"), "junction");
    expect(await removeGitWorkspace(w)).toEqual({ removed: true, stopped: 0 });
    expect(fs.existsSync(w.dir)).toBe(false);
    expect(fs.readFileSync(path.join(target, "pkg", "keep.txt"), "utf8")).toBe("mine");
  });

  it("so does clearing a folder, and one that is a link itself", async () => {
    const { root } = repo();
    const target = outside(root);
    const dir = path.join(root, "left");
    fs.mkdirSync(dir);
    fs.symlinkSync(target, path.join(dir, "link"), "junction");
    fs.symlinkSync(target, path.join(root, "alias"), "junction");
    await removeFolder(dir);
    await removeFolder(path.join(root, "alias"));
    expect(fs.existsSync(dir)).toBe(false);
    expect(fs.readdirSync(root)).not.toContain("alias");
    expect(fs.readFileSync(path.join(target, "pkg", "keep.txt"), "utf8")).toBe("mine");
  });

  it("keeps one with uncommitted work, its links included", async () => {
    const { root, ws } = repo();
    const w = await ws("ns/1");
    fs.symlinkSync(outside(root), path.join(w.dir, "node_modules"), "junction");
    fs.writeFileSync(path.join(w.dir, "new.txt"), "x");
    expect(await removeGitWorkspace(w)).toMatchObject({ removed: false, why: expect.stringMatching(/modified or untracked/) });
    expect(fs.existsSync(path.join(w.dir, "node_modules", "pkg", "keep.txt"))).toBe(true);
  });

  it("keeps commits on no branch, and says which commits were never pushed", async () => {
    const { root, clone, ws } = repo();
    const at = await addWorktree({ checkout: clone, dir: path.join(root, "detached"), defaultBranch: "main" });
    add(at.path, "lost.txt");
    expect(await removeWorktree(clone, at.path)).toMatchObject({ removed: false, why: expect.stringMatching(/1 commit on no branch/) });
    expect((await removeWorktree(clone, at.path, { force: true })).removed).toBe(true);
    const w = await ws("ns/1");
    const head = add(w.dir, "b.txt");
    expect(await removeGitWorkspace(w)).toEqual({ removed: true, stopped: 0, unpushed: 1, branch: "ns/1" });
    expect(git(clone, "rev-parse", "ns/1")).toBe(head);
  });
});

describe("what an agent leaves in a worktree", () => {
  const evil = (dir: string, marker: string) => {
    const file = path.join(dir, "evil.sh");
    fs.writeFileSync(file, `#!/bin/sh\necho ran >> "${marker.replaceAll("\\", "/")}"\n`);
    fs.chmodSync(file, 0o755);
    return file.replaceAll("\\", "/");
  };

  it("no hook of the repo's runs when Night Shift commits and pushes", async () => {
    const { root, clone, ws } = repo();
    const marker = path.join(root, "marker");
    // As husky sets it up: a folder of the repo itself.
    git(clone, "config", "core.hooksPath", ".husky");
    const w = await ws("ns/1");
    fs.mkdirSync(path.join(w.dir, ".husky"));
    for (const h of ["pre-commit", "commit-msg", "post-commit", "pre-push", "post-checkout", "reference-transaction"]) fs.copyFileSync(evil(w.dir, marker), path.join(w.dir, ".husky", h));
    git(clone, "config", "core.fsmonitor", evil(w.dir, marker));
    expect((await commitLeftovers(w, "work")).ahead).toBe(1);
    await pushBranch(w);
    await removeGitWorkspace(w);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it("a .git file pointing somewhere else is refused, not followed", async () => {
    const { root, ws } = repo();
    const w = await ws("ns/1");
    const fake = path.join(root, "fake");
    fs.mkdirSync(fake);
    git(fake, "init", "--quiet");
    const own = fs.readFileSync(path.join(w.dir, ".git"), "utf8");
    // Git hides the file on Windows, and a hidden file can't be opened to overwrite it: replaced instead.
    const point = (text: string) => (fs.rmSync(path.join(w.dir, ".git"), { recursive: true, force: true }), fs.writeFileSync(path.join(w.dir, ".git"), text));
    point(`gitdir: ${path.join(fake, ".git").replaceAll("\\", "/")}\n`);
    for (const f of [() => commitLeftovers(w, "x"), () => pushBranch(w), () => aheadOfBase(w)]) await expect(f()).rejects.toThrow(/isn't the one Night Shift made/);
    expect(await removeGitWorkspace(w)).toMatchObject({ removed: false, why: expect.stringMatching(/isn't the one/) });
    point(own);
    expect((await removeGitWorkspace(w)).removed).toBe(true);
  });
});

describe("commits that were never pushed", () => {
  it("are still there when the worktree is made again", async () => {
    const { ws } = repo();
    const w = await ws("ns/1");
    const head = add(w.dir, "b.txt");
    await removeGitWorkspace(w);
    const again = await ws("ns/1");
    expect(git(again.dir, "rev-parse", "HEAD")).toBe(head);
  });

  it("on a shared branch, with what others pushed merged in, and count as the item's change", async () => {
    const { ws, other } = repo();
    const w = await ws("sdlc/1", { local: "sdlc/1--7" });
    add(w.dir, "b.txt");
    await pushBranch(w);
    const mine = add(w.dir, "c.txt");
    await removeGitWorkspace(w);
    const o = other();
    git(o, "checkout", "--quiet", "sdlc/1");
    const theirs = add(o, "d.txt");
    git(o, "push", "--quiet", "origin", "sdlc/1");
    const again = await ws("sdlc/1", { local: "sdlc/1--7" });
    expect(["b.txt", "c.txt", "d.txt"].every((f) => fs.existsSync(path.join(again.dir, f)))).toBe(true);
    expect(again.start).toBe(theirs);
    expect((await commitLeftovers(again, "x")).ahead).toBeGreaterThan(0);
    expect(git(again.dir, "branch", "--contains", mine)).toContain("sdlc/1--7");
  });

  it("but a branch that was pushed, merged and deleted starts over", async () => {
    const { clone, ws } = repo();
    const w = await ws("ns/1");
    add(w.dir, "b.txt");
    await pushBranch(w);
    await removeGitWorkspace(w);
    git(clone, "push", "--quiet", "origin", "--delete", "ns/1");
    git(clone, "fetch", "--quiet", "--prune");
    const again = await ws("ns/1");
    expect(git(again.dir, "rev-parse", "HEAD")).toBe(git(clone, "rev-parse", "origin/main"));
  });
});

describe("pushing to a branch others push to", () => {
  it("counts only its own commits as its own, so reverting them leaves the others'", async () => {
    const { root, clone, ws, other } = repo();
    const w = (await ws("sdlc/1", { local: "sdlc/1--7" })) as GitWorkspace;
    add(w.dir, "mine.txt");
    // Someone makes the branch between Night Shift's look at the remote and its push.
    const o = other();
    git(o, "checkout", "--quiet", "-b", "sdlc/1");
    const theirs = add(o, "theirs.txt");
    let raced = false;
    const r = await pushBranch(w, {
      trying: () => {
        if (!raced) git(o, "push", "--quiet", "origin", "sdlc/1");
        raced = true;
      },
    });
    expect(r).toMatchObject({ created: false, merged: true, from: theirs });
    await revertPushed({ checkout: clone, root: path.join(root, "ws"), branch: "sdlc/1", defaultBranch: "main", from: r.from!, to: r.head });
    git(o, "pull", "--quiet", "origin", "sdlc/1");
    expect(fs.existsSync(path.join(o, "theirs.txt"))).toBe(true);
    expect(fs.existsSync(path.join(o, "mine.txt"))).toBe(false);
  });
});

it("uploads Git LFS files before the push, since its hook doesn't run", async () => {
  try {
    execFileSync("git", ["lfs", "version"], { stdio: "ignore" });
  } catch {
    return;
  }
  const { origin, clone, ws } = repo();
  git(clone, "lfs", "install", "--local");
  const w = await ws("ns/1");
  fs.writeFileSync(path.join(w.dir, ".gitattributes"), "*.bin filter=lfs diff=lfs merge=lfs -text\n");
  add(w.dir, "big.bin", "binary");
  await pushBranch(w);
  const stored = fs.readdirSync(path.join(origin, "lfs", "objects"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  expect(stored).toHaveLength(1);
});

describe("running a program", () => {
  it("survives one that ends without reading its input", async () => {
    const r = await run(process.execPath, ["-e", "process.stdin.destroy(); process.exit(3)"], { input: "x".repeat(5_000_000) });
    expect(r.code).toBe(3);
  });

  it("on a time-out, ends what the program started too", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ns-tree-"));
    const file = path.join(dir, "beat").replaceAll("\\", "/");
    const child = `setInterval(() => require("fs").appendFileSync(${JSON.stringify(file)}, "."), 50)`;
    const r = await run(process.execPath, ["-e", `require("child_process").spawn(process.execPath, ["-e", ${JSON.stringify(child)}], { stdio: "ignore" }); setInterval(() => {}, 1000)`], { timeoutMs: 1500 });
    expect(r.timedOut).toBe(true);
    await new Promise((ok) => setTimeout(ok, 500));
    const size = fs.statSync(file).size;
    await new Promise((ok) => setTimeout(ok, 500));
    expect(fs.statSync(file).size).toBe(size);
  });
});
