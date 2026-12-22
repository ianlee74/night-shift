import fs from "node:fs";
import path from "node:path";
import { run } from "./exec.js";

/**
 * Git worktrees for builds in a git workspace: a worktree per item, made from the repo's checkout on
 * this machine. Nothing here ever forces: a worktree with changes git would lose is kept and
 * reported.
 */

function slug(s: string) {
  return s.replace(/[^A-Za-z0-9_.-]+/g, "-").slice(0, 60);
}

/** Folder name of a repo inside a session folder: the repo's name without the owner. */
export function repoDirName(repo: string): string {
  return slug(repo.slice(repo.indexOf("/") + 1));
}

export interface Worktree {
  path: string;
  checkout: string;
}

export const SAFE_BRANCH = /^[A-Za-z0-9_./-]{1,200}$/;

export function safeBranch(b: string): boolean {
  return SAFE_BRANCH.test(b) && !b.includes("..") && !b.startsWith("-") && !b.endsWith(".lock");
}

/** Worktrees being made, by checkout: git locks the checkout's refs and config, so two at once can fail. */
const making = new Map<string, Promise<unknown>>();

/**
 * Adds a worktree at `dir`. With `branch`, checks out that existing remote branch (a PR's head).
 * With `newBranch`, makes that branch from the remote default branch. Otherwise detached at the
 * remote default branch.
 */
export async function addWorktree(opts: AddWorktree): Promise<Worktree & { existed?: boolean }> {
  const key = path.resolve(opts.checkout).toLowerCase();
  const mine = (making.get(key) ?? Promise.resolve()).catch(() => {}).then(() => add(opts));
  making.set(key, mine);
  try {
    return await mine;
  } finally {
    if (making.get(key) === mine) making.delete(key);
  }
}

export interface AddWorktree {
  checkout: string;
  dir: string;
  defaultBranch: string;
  branch?: string;
  newBranch?: string;
  /**
   * A branch several items take turns on: the worktree starts from it when the remote has it, and
   * from the default branch when it doesn't. Checked out under `localBranch`, a name of this item's
   * own, so two items' worktrees never hold the same local branch.
   */
  remoteBranch?: string;
  localBranch?: string;
}

async function add(opts: AddWorktree): Promise<Worktree & { existed?: boolean }> {
  for (const b of [opts.branch, opts.newBranch, opts.defaultBranch, opts.remoteBranch, opts.localBranch]) if (b !== undefined && !safeBranch(b)) throw new Error("unsafe branch name");
  const dir = path.resolve(opts.dir);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const fetch = await run("git", ["-C", opts.checkout, "fetch", "--quiet", "origin"], { timeoutMs: 180_000 });
  if (fetch.code !== 0) throw new Error(`git fetch failed in ${opts.checkout}: ${fetch.stderr.trim().slice(0, 300)}`);
  if (opts.remoteBranch) {
    // Whether the remote has it now (a tracking ref left from before it was deleted doesn't count).
    const ls = await run("git", ["-C", opts.checkout, "ls-remote", "--heads", "origin", `refs/heads/${opts.remoteBranch}`], { timeoutMs: 60_000 });
    if (ls.code !== 0) throw new Error(`git ls-remote failed in ${opts.checkout}: ${ls.stderr.trim().slice(0, 300)}`);
    const existed = ls.stdout.trim() !== "";
    const tracking = `refs/remotes/origin/${opts.remoteBranch}`;
    if (existed) {
      const f = await run("git", ["-C", opts.checkout, "fetch", "--quiet", "origin", `+refs/heads/${opts.remoteBranch}:${tracking}`], { timeoutMs: 180_000 });
      if (f.code !== 0) throw new Error(`git fetch failed in ${opts.checkout}: ${f.stderr.trim().slice(0, 300)}`);
    } else await run("git", ["-C", opts.checkout, "update-ref", "-d", tracking], { timeoutMs: 60_000 });
    const local = opts.localBranch ?? opts.remoteBranch;
    const add = await run("git", ["-C", opts.checkout, "worktree", "add", "--no-track", "-B", local, dir, existed ? `origin/${opts.remoteBranch}` : `origin/${opts.defaultBranch}`], { timeoutMs: 180_000 });
    if (add.code !== 0) throw new Error(`git worktree add failed: ${add.stderr.trim().slice(0, 300)}`);
    return { path: dir, checkout: opts.checkout, existed };
  }
  const args = opts.branch
    ? ["-C", opts.checkout, "worktree", "add", "-B", opts.branch, dir, `origin/${opts.branch}`]
    : opts.newBranch
      ? ["-C", opts.checkout, "worktree", "add", "--no-track", "-B", opts.newBranch, dir, `origin/${opts.defaultBranch}`]
      : ["-C", opts.checkout, "worktree", "add", "--detach", dir, `origin/${opts.defaultBranch}`];
  const add = await run("git", args, { timeoutMs: 180_000 });
  if (add.code !== 0) throw new Error(`git worktree add failed: ${add.stderr.trim().slice(0, 300)}`);
  return { path: dir, checkout: opts.checkout };
}

/**
 * Deletes a folder and all in it, read-only files too (git's pack files are read-only). Not
 * `fs.rmSync`: on Windows, the one in Electron's Node fails with EPERM on a read-only file.
 */
export async function removeFolder(dir: string): Promise<void> {
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 });
}

/** The folder in the checkout's `.git` that git keeps for the worktree at dir, or null when dir isn't one. */
function adminDir(dir: string): string | null {
  try {
    const to = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(path.join(dir, ".git"), "utf8"))?.[1];
    return to ? path.resolve(dir, to) : null;
  } catch {
    return null;
  }
}

/** Removes a worktree. Never forces: a worktree with uncommitted changes is kept and reported. */
export async function removeWorktree(checkout: string, dir: string): Promise<{ removed: boolean; why?: string }> {
  if (!fs.existsSync(dir)) {
    await run("git", ["-C", checkout, "worktree", "prune"]);
    return { removed: true };
  }
  const admin = adminDir(dir);
  const known = !!admin && fs.existsSync(admin);
  // Builds write deep folders, and git on Windows can't delete paths over 260 characters without core.longpaths.
  const r = await run("git", ["-C", checkout, "-c", "core.longpaths=true", "worktree", "remove", dir], { timeoutMs: 120_000 });
  if (r.code === 0) return { removed: true };
  const why = r.stderr.trim().slice(0, 300);
  // Git forgets a worktree only after finding no uncommitted work in it, even when it then can't
  // delete every file. What is left is no longer a worktree, so finish deleting it.
  if (known && !fs.existsSync(admin)) {
    try {
      await removeFolder(dir);
      return { removed: true };
    } catch (e) {
      return { removed: false, why: `${why} (${(e as Error).message})`.slice(0, 600) };
    }
  }
  return { removed: false, why };
}
