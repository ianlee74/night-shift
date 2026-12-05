import fs from "node:fs";
import path from "node:path";
import { run } from "./exec.js";
import type { ProjectConfig } from "./project-config.js";

/**
 * Git worktrees for work items, ported from Night Shift 1 (legacy/src/worktrees.ts). In Night Shift
 * 2 a work item's workspace folder (`ctx.workspace.dir()`) is its session folder: it holds one
 * worktree per repo the work changes, named after the repo. Repos it doesn't change are read from
 * the shared checkouts, which only the app moves, and only with a fast-forward pull. Nothing here
 * ever forces: a worktree with changes git would lose is kept and reported.
 */

export const NOTICES_FILE = "notices.md";

function slug(s: string) {
  return s.replace(/[^A-Za-z0-9_.-]+/g, "-").slice(0, 60);
}

/** Folder name of a repo inside a session folder: the repo's name without the owner. */
export function repoDirName(repo: string): string {
  return slug(repo.slice(repo.indexOf("/") + 1));
}

export interface ProjectCheckouts {
  /** Primary repo's checkout. */
  checkout: string;
  /** Per-instance paths of other repos' shared checkouts, keyed by short name. */
  checkouts?: Record<string, string>;
}

/**
 * Shared checkout of a repo on this machine: the instance setting, the primary checkout, or by
 * default a sibling of the primary checkout named after the repo.
 */
export function sharedCheckout(cfg: ProjectConfig, entry: ProjectCheckouts, repo: string): string {
  const r = cfg.repos.find((x) => x.repo.toLowerCase() === repo.toLowerCase());
  if (!r) throw new Error(`${repo} is not in the project`);
  const set = entry.checkouts?.[r.short];
  if (set) return set;
  const primary = cfg.repos.find((x) => x.default) ?? cfg.repos[0]!;
  if (r === primary) return entry.checkout;
  if (r.checkout) {
    // Older configs: this repo is checked out inside another repo's checkout.
    const i = r.checkout.indexOf(":");
    const parent = cfg.repos.find((x) => x.short === r.checkout!.slice(0, i))!;
    return path.join(sharedCheckout(cfg, entry, parent.repo), r.checkout.slice(i + 1));
  }
  return path.join(path.dirname(path.resolve(entry.checkout)), repoDirName(r.repo));
}

export interface Worktree {
  path: string;
  checkout: string;
}

export const SAFE_BRANCH = /^[A-Za-z0-9_./-]{1,200}$/;

export function safeBranch(b: string): boolean {
  return SAFE_BRANCH.test(b) && !b.includes("..") && !b.startsWith("-") && !b.endsWith(".lock");
}

/**
 * Adds a worktree at `dir`. With `branch`, checks out that existing remote branch (a PR's head).
 * With `newBranch`, makes that branch from the remote default branch. Otherwise detached at the
 * remote default branch.
 */
export async function addWorktree(opts: {
  checkout: string;
  dir: string;
  defaultBranch: string;
  branch?: string;
  newBranch?: string;
}): Promise<Worktree> {
  for (const b of [opts.branch, opts.newBranch, opts.defaultBranch]) if (b !== undefined && !safeBranch(b)) throw new Error("unsafe branch name");
  const dir = path.resolve(opts.dir);
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const fetch = await run("git", ["-C", opts.checkout, "fetch", "--quiet", "origin"], { timeoutMs: 180_000 });
  if (fetch.code !== 0) throw new Error(`git fetch failed in ${opts.checkout}: ${fetch.stderr.trim().slice(0, 300)}`);
  const args = opts.branch
    ? ["-C", opts.checkout, "worktree", "add", "-B", opts.branch, dir, `origin/${opts.branch}`]
    : opts.newBranch
      ? ["-C", opts.checkout, "worktree", "add", "-B", opts.newBranch, dir, `origin/${opts.defaultBranch}`]
      : ["-C", opts.checkout, "worktree", "add", "--detach", dir, `origin/${opts.defaultBranch}`];
  const add = await run("git", args, { timeoutMs: 180_000 });
  if (add.code !== 0) throw new Error(`git worktree add failed: ${add.stderr.trim().slice(0, 300)}`);
  return { path: dir, checkout: opts.checkout };
}

/** Removes a worktree. Never forces: a worktree with uncommitted changes is kept and reported. */
export async function removeWorktree(checkout: string, dir: string): Promise<{ removed: boolean; why?: string }> {
  if (!fs.existsSync(dir)) {
    await run("git", ["-C", checkout, "worktree", "prune"]);
    return { removed: true };
  }
  const r = await run("git", ["-C", checkout, "worktree", "remove", dir], { timeoutMs: 120_000 });
  if (r.code === 0) return { removed: true };
  return { removed: false, why: r.stderr.trim().slice(0, 300) };
}

/** The checkout a worktree belongs to (the folder holding the shared .git). */
async function ownerCheckout(dir: string): Promise<string | null> {
  const r = await run("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (r.code !== 0) return null;
  const common = path.resolve(r.stdout.trim());
  return path.basename(common) === ".git" ? path.dirname(common) : common;
}

export interface SessionCleanup {
  removed: boolean;
  /** Each worktree found: its owner checkout, the branch it had, and whether it went. */
  worktrees: { dir: string; checkout: string | null; branch: string | null; removed: boolean; why?: string }[];
}

/**
 * Removes every worktree in a session folder, each through its own checkout, never forced. The
 * folder itself goes only when nothing but the notices file is left.
 */
export async function removeSession(sessionDir: string): Promise<SessionCleanup> {
  const out: SessionCleanup = { removed: true, worktrees: [] };
  if (!fs.existsSync(sessionDir)) return out;
  for (const name of fs.readdirSync(sessionDir)) {
    const dir = path.join(sessionDir, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    if (!fs.existsSync(path.join(dir, ".git"))) continue;
    const checkout = await ownerCheckout(dir);
    const branch = await currentBranch(dir);
    if (!checkout) {
      out.worktrees.push({ dir, checkout, branch, removed: false, why: "not a git worktree" });
      continue;
    }
    const r = await removeWorktree(checkout, dir);
    out.worktrees.push({ dir, checkout, branch, removed: r.removed, why: r.why });
  }
  const left = fs.readdirSync(sessionDir).filter((n) => n !== NOTICES_FILE);
  if (left.length || out.worktrees.some((w) => !w.removed)) {
    out.removed = false;
    return out;
  }
  fs.rmSync(sessionDir, { recursive: true, force: true });
  return out;
}

export interface PullResult {
  ok: boolean;
  /** HEAD moved. */
  moved: boolean;
  from?: string;
  to?: string;
  why?: string;
}

/**
 * Brings a shared checkout up to date: fetch, then a fast-forward merge of origin/<default>, only
 * when the checkout is clean and on the default branch. Anything else is left alone and reported.
 */
export async function pullShared(checkout: string, defaultBranch: string): Promise<PullResult> {
  if (!fs.existsSync(path.join(checkout, ".git"))) return { ok: false, moved: false, why: `${checkout} is not a git checkout` };
  const branch = await currentBranch(checkout);
  if (branch !== defaultBranch) return { ok: false, moved: false, why: `${checkout} is on ${branch ?? "a detached HEAD"}, not ${defaultBranch}` };
  const status = await run("git", ["-C", checkout, "status", "--porcelain", "--untracked-files=no"]);
  if (status.code !== 0) return { ok: false, moved: false, why: status.stderr.trim().slice(0, 300) };
  if (status.stdout.trim()) return { ok: false, moved: false, why: `${checkout} has uncommitted changes` };
  const fetch = await run("git", ["-C", checkout, "fetch", "--quiet", "origin"], { timeoutMs: 180_000 });
  if (fetch.code !== 0) return { ok: false, moved: false, why: `git fetch failed: ${fetch.stderr.trim().slice(0, 300)}` };
  const from = (await run("git", ["-C", checkout, "rev-parse", "HEAD"])).stdout.trim();
  const merge = await run("git", ["-C", checkout, "merge", "--ff-only", "--quiet", `origin/${defaultBranch}`], { timeoutMs: 120_000 });
  if (merge.code !== 0) return { ok: false, moved: false, from, why: `${checkout} can't fast-forward to origin/${defaultBranch}: ${merge.stderr.trim().slice(0, 200)}` };
  const to = (await run("git", ["-C", checkout, "rev-parse", "HEAD"])).stdout.trim();
  return { ok: true, moved: from !== to, from, to };
}

/** Appends a line to a session's notices file (what changed under it while it ran). */
export function appendNotice(sessionDir: string, line: string) {
  if (!fs.existsSync(sessionDir)) return;
  fs.appendFileSync(path.join(sessionDir, NOTICES_FILE), `- ${line.replace(/[\r\n]+/g, " ")}\n`);
}

/** Local branch merged into origin/<default>: `git cherry` shows no `+` lines (current skill §7). */
export async function branchMerged(checkout: string, defaultBranch: string, branch: string): Promise<boolean> {
  const r = await run("git", ["-C", checkout, "cherry", `origin/${defaultBranch}`, branch]);
  if (r.code !== 0) return false;
  return !r.stdout.split("\n").some((l) => l.startsWith("+"));
}

export async function deleteLocalBranch(checkout: string, branch: string): Promise<boolean> {
  // -d, never -D: git refuses unless the branch is merged somewhere it can see.
  const r = await run("git", ["-C", checkout, "branch", "-d", branch]);
  return r.code === 0;
}

export async function currentBranch(dir: string): Promise<string | null> {
  const r = await run("git", ["-C", dir, "rev-parse", "--abbrev-ref", "HEAD"]);
  const b = r.stdout.trim();
  return r.code === 0 && b && b !== "HEAD" ? b : null;
}
