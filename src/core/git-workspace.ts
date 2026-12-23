import fs from "node:fs";
import path from "node:path";
import { remoteError, run, runRemote } from "../github/exec.js";
import { addWorktree, removeFolder, removeWorktree, repoDirName, safeBranch } from "../github/worktrees.js";
import { stopStrayProcesses } from "./stray-processes.js";

/**
 * Git workspaces for agent builds: each item gets its own worktree made from the repo's local
 * checkout (which is never changed), on a branch of its own. The build commits there; the
 * `git-push` action pushes the branch. Ported from the old code builder.
 */

/** The GitHub connector's `repos` tool: the project's repos on that connection. */
export interface RepoInfo {
  repo: string;
  short: string;
  default: boolean;
  path: string | null;
  defaultBranch: string;
}

export interface GitWorkspace {
  repo: string;
  branch: string;
  base: string;
  dir: string;
  checkout: string;
  pushed?: boolean;
  /** The project's setup command has run in it. */
  setup?: boolean;
  /** The GitHub connection the repo comes from. */
  connector?: string;
  /** Made because the project requires a worktree for every agent run (shared by the item's steps). */
  auto?: boolean;
  /**
   * A named branch other items may also work on (a git workspace's `branch`). Its local branch is
   * `local`, one of this item's own; pushes go to `branch` on the remote, merging in what others
   * pushed meanwhile, and cancelling never deletes it unless this item made it.
   */
  shared?: boolean;
  local?: string;
  /** Where the worktree started: what "no change" is measured from on a shared branch. */
  start?: string;
  /** The step that added it, when it isn't the repo its step starts in (see multi-repo.ts). */
  step?: string;
}

/** A branch named by a template, e.g. `sdlc/issue-{{data.number}}`: each field must be a plain word or number, so outside text can't shape it. */
export function branchFromTemplate(template: string, value: (path: string[]) => unknown): string {
  const b = template.replace(/\{\{\s*([A-Za-z_][\w.]*)\s*\}\}/g, (_m, p: string) => {
    const v = value(p.split("."));
    if ((typeof v !== "string" && typeof v !== "number") || !/^[A-Za-z0-9_-]{1,64}$/.test(String(v)))
      throw new Error(`The branch ${template} needs {{${p}}} to be a number or a plain word (letters, digits, - and _), and it is ${v === undefined || v === null ? "empty" : JSON.stringify(String(v).slice(0, 40))}`);
    return String(v);
  });
  if (!safeBranch(b)) throw new Error(`"${b}" isn't a branch name Night Shift will use`);
  return b;
}

export function pickRepo(all: RepoInfo[], repo?: string): RepoInfo {
  const r = (repo ? all.find((x) => x.repo.toLowerCase() === repo.toLowerCase()) : undefined) ?? all.find((x) => x.default) ?? (all.length === 1 ? all[0] : undefined);
  if (!r)
    throw new Error(
      !all.length
        ? `Working on code needs the repo${repo ? ` ${repo}` : ""} in the pipeline's project, with its local checkout. Add it in Projects → Settings.`
        : repo
          ? `${repo} isn't in the pipeline's project. Add it in Projects → Settings.`
          : "Say which repo to check out: the project has several",
    );
  return r;
}

export function branchName(prefix: string, id: number, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  const b = `${prefix}${id}${slug ? `-${slug}` : ""}`;
  if (!safeBranch(b)) throw new Error(`"${b}" isn't a branch name Night Shift will use`);
  return b;
}

/** Whether a worktree is checked out at dir: a folder alone isn't one (a process can write into a removed worktree's place). */
export function hasWorktree(dir: string): boolean {
  return fs.existsSync(path.join(dir, ".git"));
}

/**
 * Clears what is left at a removed worktree's place, so a worktree can be made there again. Programs
 * still running from it (left by an AI run) are stopped first. Returns how many were stopped.
 */
async function clearLeftover(checkout: string, dir: string) {
  if (!fs.existsSync(dir) || hasWorktree(dir) || path.resolve(dir) === path.resolve(checkout)) return 0;
  const stopped = await stopStrayProcesses(dir);
  try {
    await removeFolder(dir);
  } catch (e) {
    throw new Error(`Couldn't clear ${dir}, left where a worktree was removed (something may still be using it): ${(e as Error).message}`);
  }
  await run("git", ["-C", checkout, "worktree", "prune"]);
  return stopped;
}

/** Makes (or reuses) the item's worktree. */
export async function prepareGitWorkspace(o: { info: RepoInfo; root: string; branch: string; existing: boolean; shared?: { local: string }; dir?: string }): Promise<GitWorkspace> {
  if (!o.info.path) throw new Error(`Set where ${o.info.repo} is checked out on this computer: its local checkout, on the repo in Projects → Settings`);
  const dir = o.dir ?? path.join(o.root, repoDirName(o.info.repo));
  if (o.shared) {
    if (!hasWorktree(dir)) {
      await clearLeftover(o.info.path, dir);
      await addWorktree({ checkout: o.info.path, dir, defaultBranch: o.info.defaultBranch, remoteBranch: o.branch, localBranch: o.shared.local });
    }
    const start = (await git(dir, ["rev-parse", "HEAD"])).trim();
    return { repo: o.info.repo, branch: o.branch, base: o.info.defaultBranch, dir, checkout: o.info.path, shared: true, local: o.shared.local, start };
  }
  if (!hasWorktree(dir)) {
    await clearLeftover(o.info.path, dir);
    await addWorktree({ checkout: o.info.path, dir, defaultBranch: o.info.defaultBranch, ...(o.existing ? { branch: o.branch } : { newBranch: o.branch }) });
  }
  return { repo: o.info.repo, branch: o.branch, base: o.info.defaultBranch, dir, checkout: o.info.path };
}

async function git(dir: string, args: string[], timeoutMs = 180_000): Promise<string> {
  const r = await run("git", ["-C", dir, ...args], { timeoutMs });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.stderr.trim().slice(0, 300)}`);
  return r.stdout;
}

/** Commits what a run left uncommitted; returns the head and how many commits it is ahead of the base. */
export async function commitLeftovers(ws: GitWorkspace, message: string): Promise<{ head: string; ahead: number; conflicts: string[] }> {
  const conflicts = (await git(ws.dir, ["diff", "--name-only", "--diff-filter=U"])).split("\n").map((s) => s.trim()).filter(Boolean);
  if (conflicts.length) return { head: "", ahead: 0, conflicts };
  if ((await git(ws.dir, ["status", "--porcelain"])).trim()) {
    await git(ws.dir, ["add", "-A"]);
    await git(ws.dir, ["commit", "--quiet", "-m", message]);
  }
  const head = (await git(ws.dir, ["rev-parse", "HEAD"])).trim();
  // On a shared branch, what this item added since its worktree started; otherwise what the branch adds to its base.
  const from = ws.shared && ws.start ? ws.start : `origin/${ws.base}`;
  const ahead = Number((await git(ws.dir, ["rev-list", "--count", `${from}..HEAD`]).catch(() => "0")).trim()) || 0;
  return { head, ahead, conflicts };
}

/** How many commits the branch has that the base doesn't, or null when git can't tell (no remote base to compare with). */
export async function aheadOfBase(ws: GitWorkspace): Promise<number | null> {
  // A shared branch: what the remote branch doesn't have yet (once the remote has it).
  let from = `origin/${ws.base}`;
  if (ws.shared && (await run("git", ["-C", ws.dir, "rev-parse", "--verify", "--quiet", `refs/remotes/origin/${ws.branch}`], { timeoutMs: 60_000 })).code === 0) from = `origin/${ws.branch}`;
  const r = await run("git", ["-C", ws.dir, "rev-list", "--count", `${from}..HEAD`], { timeoutMs: 60_000 });
  const n = Number(r.stdout.trim());
  return r.code === 0 && Number.isFinite(n) ? n : null;
}

export interface CoAuthor {
  name: string;
  email: string;
}

/**
 * Adds a `Co-authored-by:` line for `who` to each commit the remote doesn't have yet. Author,
 * committer and dates stay as they are (the commits are still yours); only the message changes, so
 * their ids change. Commits already on the remote are never touched, so a push never needs force.
 * Signed commits are left alone (rewording would drop the signature), and so is the whole branch
 * if any is signed. Returns how many commits were reworded, or why none were.
 */
export async function creditCoAuthor(ws: GitWorkspace, who: CoAuthor): Promise<{ reworded: number; skipped?: string }> {
  if (/[<>\n]/.test(who.name) || !/^[^\s<>]+@[^\s<>]+$/.test(who.email)) return { reworded: 0, skipped: "the co-author isn't a plain name and email" };
  const trailer = `Co-authored-by: ${who.name} <${who.email}>`;
  const shas = (await git(ws.dir, ["rev-list", "--reverse", "--topo-order", "HEAD", "--not", "--remotes=origin"])).split("\n").map((x) => x.trim()).filter(Boolean);
  if (!shas.length) return { reworded: 0 };
  const raw = new Map<string, string>();
  for (const sha of shas) {
    const c = await git(ws.dir, ["cat-file", "commit", sha]);
    if (/^gpgsig(-sha256)? /m.test(c.slice(0, c.indexOf("\n\n")))) return { reworded: 0, skipped: "the branch has signed commits" };
    raw.set(sha, c);
  }
  const map = new Map<string, string>();
  let reworded = 0;
  for (const sha of shas) {
    const c = raw.get(sha)!;
    const cut = c.indexOf("\n\n");
    const head = (cut < 0 ? c : c.slice(0, cut)).replace(/^parent ([0-9a-f]+)$/gm, (_l, p: string) => `parent ${map.get(p) ?? p}`);
    const msg = cut < 0 ? "" : c.slice(cut + 2);
    const has = msg.split("\n").some((l) => l.trim().toLowerCase() === trailer.toLowerCase());
    let next = msg;
    if (!has) {
      const r = await run("git", ["-C", ws.dir, "interpret-trailers", "--if-exists", "addIfDifferent", "--trailer", trailer], { input: msg, timeoutMs: 30_000 });
      if (r.code !== 0) throw new Error(`git interpret-trailers failed: ${r.stderr.trim().slice(0, 300)}`);
      next = r.stdout;
      reworded++;
    }
    const body = `${head}\n\n${next}`;
    if (body === c) {
      map.set(sha, sha);
      continue;
    }
    const h = await run("git", ["-C", ws.dir, "hash-object", "-t", "commit", "-w", "--stdin"], { input: body, timeoutMs: 30_000 });
    if (h.code !== 0) throw new Error(`git hash-object failed: ${h.stderr.trim().slice(0, 300)}`);
    map.set(sha, h.stdout.trim());
  }
  const old = shas[shas.length - 1]!;
  const tip = map.get(old)!;
  // Only if HEAD is still the commit we read, so nothing that landed meanwhile is lost.
  if (tip !== old) await git(ws.dir, ["update-ref", "-m", "night-shift: credit co-author", "HEAD", tip, old]);
  return { reworded };
}

/** Pushes the branch (never forcing). `created` is true when this push made the remote branch. */
export async function pushBranch(
  ws: GitWorkspace,
  /** An earlier push nobody saw the end of (`tried`), and where to note this one before it goes out (`trying`). */
  o: { tried?: PushTry; trying?(t: PushTry): void } = {},
): Promise<{ head: string; created: boolean; merged?: boolean; from?: string | null }> {
  const ls = await runRemote(["-C", ws.dir, "ls-remote", "--heads", "origin", `refs/heads/${ws.branch}`], 60_000);
  if (ls.code !== 0) {
    const e = remoteError("git push failed", ls);
    if (e.unavailable) throw e;
  }
  const now = ls.code === 0 ? (ls.stdout.trim().split(/\s+/)[0] ?? null) || null : null;
  // The remote is at exactly what an earlier try pushed: that push landed, so what it made is this item's.
  const landed = !!now && o.tried?.head === now;
  // The remote branch's head before this item's push: where its own commits start.
  const from = landed ? o.tried!.from : now;
  const existed = ls.code !== 0 || from !== null;
  const push = async () => {
    if (ls.code === 0) o.trying?.({ from, head: (await git(ws.dir, ["rev-parse", "HEAD"])).trim() });
    return runRemote(["-C", ws.dir, "push", "--quiet", "origin", `HEAD:refs/heads/${ws.branch}`], 300_000);
  };
  let p = await push();
  let merged = false;
  // Someone else pushed to a shared branch meanwhile (a reviewer's edit, another stage): merge theirs in and push again. Never force.
  if (p.code !== 0 && ws.shared && /rejected|fetch first|non-fast-forward/i.test(p.stderr)) {
    const f = await runRemote(["-C", ws.dir, "fetch", "--quiet", "origin", `+refs/heads/${ws.branch}:refs/remotes/origin/${ws.branch}`], 180_000);
    if (f.code !== 0) throw remoteError("git fetch failed", f);
    const m = await run("git", ["-C", ws.dir, "merge", "--no-edit", `origin/${ws.branch}`], { timeoutMs: 120_000 });
    if (m.code !== 0) {
      await run("git", ["-C", ws.dir, "merge", "--abort"], { timeoutMs: 60_000 });
      throw new Error(`git push failed: ${ws.branch} moved on the remote, and merging it in conflicts. Merge origin/${ws.branch} in ${ws.dir} by hand, or run the step again.`);
    }
    merged = true;
    p = await push();
  }
  if (p.code !== 0) throw remoteError("git push failed", p);
  const head = (await git(ws.dir, ["rev-parse", "HEAD"])).trim();
  return { head, created: !existed, ...(ws.shared ? { merged, from } : {}) };
}

/** A push that was sent: where the remote branch was before it (null: it wasn't there), and the commit it pushed. */
export interface PushTry {
  from: string | null;
  head: string;
}

/** The head of a branch on the remote, or null when the remote doesn't have it. */
export async function remoteHead(checkout: string, branch: string): Promise<string | null> {
  if (!safeBranch(branch)) throw new Error("unsafe branch name");
  const ls = await runRemote(["-C", checkout, "ls-remote", "--heads", "origin", `refs/heads/${branch}`], 60_000);
  if (ls.code !== 0) throw remoteError(`git ls-remote failed in ${checkout}`, ls);
  return ls.stdout.trim().split(/\s+/)[0] || null;
}

/**
 * Reverts the commits one item pushed to a shared branch (`from`, exclusive, to `to`), newest first,
 * in a worktree of its own, and pushes the reverts: nothing is forced and nobody's history is
 * rewritten. Merge commits (the base or the remote merged in) are left alone. Returns how many
 * commits were reverted.
 */
export async function revertPushed(o: { checkout: string; root: string; branch: string; defaultBranch: string; from: string | null; to: string }): Promise<{ reverted: number }> {
  const dir = path.join(o.root, `revert-${Date.now()}`);
  await addWorktree({ checkout: o.checkout, dir, defaultBranch: o.defaultBranch, remoteBranch: o.branch, localBranch: `${o.branch}-revert-${Date.now()}` });
  try {
    const range = o.from ? `${o.from}..${o.to}` : o.to;
    const shas = (await git(dir, ["rev-list", "--no-merges", range, ...(o.from ? [] : ["--not", `origin/${o.defaultBranch}`])])).split("\n").map((x) => x.trim()).filter(Boolean);
    for (const sha of shas) {
      const r = await run("git", ["-C", dir, "revert", "--no-edit", sha], { timeoutMs: 120_000 });
      if (r.code !== 0) {
        await run("git", ["-C", dir, "revert", "--abort"], { timeoutMs: 60_000 });
        throw new Error(`Reverting ${sha.slice(0, 12)} on ${o.branch} conflicts with later commits: revert it by hand`);
      }
    }
    if (shas.length) {
      const p = await run("git", ["-C", dir, "push", "--quiet", "origin", `HEAD:refs/heads/${o.branch}`], { timeoutMs: 300_000 });
      if (p.code !== 0) throw new Error(`git push failed: ${p.stderr.trim().slice(0, 300)}`);
    }
    return { reverted: shas.length };
  } finally {
    await removeWorktree(o.checkout, dir);
  }
}

/**
 * Removes an item's worktree. Programs an AI run left running from inside it (a local server, a game
 * client) are stopped first, so its files can go; `stopped` says how many process trees that was.
 */
export async function removeGitWorkspace(ws: GitWorkspace): Promise<{ removed: boolean; why?: string; stopped: number }> {
  if (!hasWorktree(ws.dir)) return { removed: true, stopped: await clearLeftover(ws.checkout, ws.dir) };
  const stopped = fs.existsSync(ws.dir) ? await stopStrayProcesses(ws.dir) : 0;
  return { ...(await removeWorktree(ws.checkout, ws.dir)), stopped };
}
