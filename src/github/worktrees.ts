import fs from "node:fs";
import path from "node:path";
import { cant } from "../core/step-errors.js";
import { git, remoteError, runRemote } from "./exec.js";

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
export async function addWorktree(opts: AddWorktree): Promise<Added> {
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

/** What a worktree was made on: `kept` commits of its local branch that were never pushed, still there; `start` is the remote commit it is measured from. */
export type Added = Worktree & { existed?: boolean; kept?: number; start?: string };

/** Where a branch's last pushed commit is noted in the checkout, so it stays known when the remote branch is gone. */
export const PUSHED = "refs/night-shift/pushed/";

/** How many commits a local branch has that no branch on the remote has (as last fetched). 0 when there is no such branch. */
async function unpushed(checkout: string, local: string): Promise<number> {
  const ref = `refs/heads/${local}`;
  if ((await git(["-C", checkout, "rev-parse", "--verify", "--quiet", ref])).code !== 0) return 0;
  // A branch deleted on the remote after its merge was pushed all the same: `pushed` remembers.
  const r = await git(["-C", checkout, "rev-list", "--count", ref, "--not", "--remotes=origin", `--glob=${PUSHED}*`]);
  // Not known isn't none: starting the branch over could throw commits away.
  if (r.code !== 0) throw new Error(`Couldn't tell whether ${local} in ${checkout} has commits that were never pushed: ${r.stderr.trim().slice(0, 300)}`);
  return Number(r.stdout.trim()) || 0;
}

async function add(opts: AddWorktree): Promise<Added> {
  for (const b of [opts.branch, opts.newBranch, opts.defaultBranch, opts.remoteBranch, opts.localBranch]) if (b !== undefined && !safeBranch(b)) throw new Error("unsafe branch name");
  const dir = path.resolve(opts.dir);
  const at = ["-C", opts.checkout];
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const local = opts.remoteBranch ? (opts.localBranch ?? opts.remoteBranch) : (opts.branch ?? opts.newBranch);
  // Forgets worktrees whose folder is gone, which would still hold their branch.
  await git([...at, "worktree", "prune"]);
  // Asked before the fetch, which may drop the note of a branch deleted on the remote.
  let kept = local ? await unpushed(opts.checkout, local) : 0;
  const fetch = await runRemote([...at, "fetch", "--quiet", "origin"], 180_000);
  if (fetch.code !== 0) throw remoteError(`git fetch failed in ${opts.checkout}`, fetch);
  let existed: boolean | undefined;
  let from = opts.branch ?? opts.defaultBranch;
  if (opts.remoteBranch) {
    // Whether the remote has it now (a tracking ref left from before it was deleted doesn't count).
    const ls = await runRemote([...at, "ls-remote", "--heads", "origin", `refs/heads/${opts.remoteBranch}`], 60_000);
    if (ls.code !== 0) throw remoteError(`git ls-remote failed in ${opts.checkout}`, ls);
    existed = ls.stdout.trim() !== "";
    const tracking = `refs/remotes/origin/${opts.remoteBranch}`;
    if (existed) {
      const f = await runRemote([...at, "fetch", "--quiet", "origin", `+refs/heads/${opts.remoteBranch}:${tracking}`], 180_000);
      if (f.code !== 0) throw remoteError(`git fetch failed in ${opts.checkout}`, f);
      from = opts.remoteBranch;
    } else await git([...at, "update-ref", "-d", tracking]);
  }
  if (kept && local) kept = await unpushed(opts.checkout, local);
  const start = `refs/remotes/origin/${from}`;
  const args = !local
    ? ["--detach", dir, start]
    : // Commits of its own that were never pushed (a run that failed before its push): carried on from, never started over.
      kept
      ? [dir, local]
      : [...(opts.branch ? [] : ["--no-track"]), "-B", local, dir, opts.branch ? `origin/${from}` : start];
  const add = await git([...at, "worktree", "add", ...args], { timeoutMs: 180_000 });
  if (add.code !== 0) throw new Error(`git worktree add failed: ${add.stderr.trim().slice(0, 300)}`);
  if (kept && (opts.branch || existed)) {
    // What others pushed meanwhile comes in too. When that conflicts the commits stay as they are, and the push says so.
    const m = await git(["-C", dir, "merge", "--no-edit", "--quiet", start], { timeoutMs: 120_000 });
    if (m.code !== 0) await git(["-C", dir, "merge", "--abort"]);
  }
  const base = await git([...at, "rev-parse", "--verify", "--quiet", start]);
  return { path: dir, checkout: opts.checkout, ...(existed !== undefined ? { existed } : {}), ...(kept ? { kept } : {}), ...(base.code === 0 ? { start: base.stdout.trim() } : {}) };
}

/**
 * Takes out every link in a folder (symbolic links, junctions, and folders where another drive is
 * mounted) without following any, so deleting the folder can't reach what they point at: git on
 * Windows empties a junction's target. `keep` says which to leave (paths relative to dir, with `/`).
 */
export async function unlinkInside(dir: string, keep: (rel: string) => boolean = () => false): Promise<void> {
  const device = (await fs.promises.lstat(dir)).dev;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop()!;
    for (const e of await fs.promises.readdir(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (!e.isSymbolicLink() && !e.isDirectory()) continue;
      const st = await fs.promises.lstat(p);
      if (st.isSymbolicLink()) {
        if (keep(path.relative(dir, p).split(path.sep).join("/"))) continue;
        // A junction is a folder to some calls and a file to others.
        await fs.promises.unlink(p).catch(() => fs.promises.rmdir(p));
      } else if (st.dev !== device) await fs.promises.rmdir(p);
      else stack.push(p);
    }
  }
}

/**
 * Deletes a folder and all in it, read-only files too (git's pack files are read-only). Not
 * `fs.rmSync`: on Windows, the one in Electron's Node fails with EPERM on a read-only file. What a
 * link in it points at is left alone.
 */
export async function removeFolder(dir: string): Promise<void> {
  const st = await fs.promises.lstat(dir).catch(() => null);
  if (st?.isDirectory()) await unlinkInside(dir);
  await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 });
}

const samePath = (a: string, b: string) => {
  const real = (p: string) => {
    try {
      return fs.realpathSync.native(p);
    } catch {
      return path.resolve(p);
    }
  };
  const [x, y] = [real(a), real(b)];
  return process.platform === "win32" ? x.toLowerCase() === y.toLowerCase() : x === y;
};

/** The folder a `.git` file points at, or null when dir's `.git` isn't one. */
function pointedAt(dir: string): string | null {
  try {
    const file = path.join(dir, ".git");
    if (!fs.lstatSync(file).isFile()) return null;
    const to = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(file, "utf8"))?.[1];
    return to ? path.resolve(dir, to) : null;
  } catch {
    return null;
  }
}

/**
 * The folder in the checkout's `.git` that git keeps for the worktree at dir. It's found from the
 * checkout's side: the worktree's own `.git` file is in reach of whoever edits files there, and one
 * pointing elsewhere would have git read its settings, some of which are programs to run, from a
 * place they chose. Throws when the two don't agree.
 */
export async function gitDirOf(checkout: string, dir: string): Promise<string> {
  const c = await git(["-C", checkout, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (c.code !== 0) throw new Error(`${checkout} isn't a git checkout: ${c.stderr.trim().slice(0, 300)}`);
  const common = path.resolve(c.stdout.trim());
  if (samePath(checkout, dir)) return common;
  const all = path.join(common, "worktrees");
  for (const name of fs.existsSync(all) ? fs.readdirSync(all) : []) {
    const admin = path.join(all, name);
    let back: string;
    try {
      back = path.resolve(admin, fs.readFileSync(path.join(admin, "gitdir"), "utf8").trim());
    } catch {
      continue;
    }
    if (!samePath(path.dirname(back), dir)) continue;
    const to = pointedAt(dir);
    if (to && samePath(to, admin)) return admin;
    break;
  }
  throw cant(`The .git file of ${dir} isn't the one Night Shift made, so it runs no git there. If you moved the folder or its checkout, run: git -C "${checkout}" worktree repair "${dir}"`);
}

/** Git in a worktree, with the git folder named, so its `.git` file has no say in which one is used. */
export async function treeGit(checkout: string, dir: string): Promise<(args: string[], opts?: { timeoutMs?: number; input?: string }) => ReturnType<typeof git>> {
  const admin = await gitDirOf(checkout, dir);
  return (args, opts) => git(["-C", dir, `--git-dir=${admin}`, `--work-tree=${dir}`, ...args], opts);
}

/**
 * Removes a worktree. Never forces: one with uncommitted changes, or with commits on no branch, is
 * kept and reported. `unpushed`: commits the remote doesn't have, which stay on `branch` in the
 * checkout. `force` is for a worktree that holds nobody's work.
 */
export async function removeWorktree(checkout: string, dir: string, o: { force?: boolean } = {}): Promise<{ removed: boolean; why?: string; unpushed?: number; branch?: string }> {
  if (!fs.existsSync(dir)) {
    await git(["-C", checkout, "worktree", "prune"]);
    return { removed: true };
  }
  let admin: string;
  let left: { unpushed: number; branch: string } | undefined;
  try {
    const at = await treeGit(checkout, dir);
    admin = await gitDirOf(checkout, dir);
    if (samePath(checkout, dir)) return { removed: false, why: `${dir} is the checkout itself` };
    if (!o.force) {
      const st = await at(["status", "--porcelain", "--untracked-files=normal"], { timeoutMs: 120_000 });
      if (st.code !== 0) return { removed: false, why: st.stderr.trim().slice(0, 300) };
      if (st.stdout.trim()) return { removed: false, why: `'${dir}' contains modified or untracked files` };
      const count = async (...not: string[]) => {
        const r = await at(["rev-list", "--count", "HEAD", "--not", ...not]);
        // Not known isn't none.
        if (r.code !== 0) throw new Error(`Couldn't tell whether '${dir}' has commits that were never pushed: ${r.stderr.trim().slice(0, 300)}`);
        return Number(r.stdout.trim()) || 0;
      };
      const branch = (await at(["symbolic-ref", "--quiet", "--short", "HEAD"])).stdout.trim();
      const n = await count("--remotes=origin", `--glob=${PUSHED}*`);
      if (n && branch) left = { unpushed: n, branch };
      const lost = n && !branch ? await count("--branches", "--tags", "--remotes") : 0;
      if (lost) return { removed: false, why: `'${dir}' has ${lost} commit${lost === 1 ? "" : "s"} on no branch` };
    }
    const files = await at(["ls-files", "-z", "--stage"]);
    if (files.code !== 0) return { removed: false, why: files.stderr.trim().slice(0, 300) };
    const index = files.stdout.split("\0");
    // What git would refuse: found out before anything is taken out of it.
    if (!o.force && fs.existsSync(path.join(admin, "locked"))) return { removed: false, why: `'${dir}' is locked` };
    if (!o.force && (index.some((l) => l.startsWith("160000 ")) || fs.existsSync(path.join(admin, "modules")))) return { removed: false, why: `'${dir}' has submodules, and git doesn't remove a worktree with those` };
    // Clean, so a link is a tracked one (git takes those out itself) or an ignored one, such as a node_modules junction.
    const tracked = new Set(
      index
        .filter((l) => l.startsWith("120000 "))
        .map((l) => l.slice(l.indexOf("\t") + 1)),
    );
    await unlinkInside(dir, (rel) => !o.force && tracked.has(rel));
  } catch (e) {
    return { removed: false, why: (e as Error).message.slice(0, 600) };
  }
  // Builds write deep folders, and git on Windows can't delete paths over 260 characters without core.longpaths.
  const r = await git(["-C", checkout, "-c", "core.longpaths=true", "worktree", "remove", ...(o.force ? ["--force"] : []), dir], { timeoutMs: 120_000 });
  if (r.code === 0) return { removed: true, ...left };
  const why = r.stderr.trim().slice(0, 300);
  // Git forgets a worktree only after finding no uncommitted work in it, even when it then can't
  // delete every file. What is left is no longer a worktree, so finish deleting it.
  if (!fs.existsSync(admin)) {
    try {
      await removeFolder(dir);
      return { removed: true, ...left };
    } catch (e) {
      return { removed: false, why: `${why} (${(e as Error).message})`.slice(0, 600) };
    }
  }
  return { removed: false, why };
}
