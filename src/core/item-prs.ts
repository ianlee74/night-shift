import { repoDirName } from "../github/worktrees.js";
import type { PRSummary } from "../codehost/tools.js";
import type { ProjectConfig } from "./config.js";
import { atLeast } from "./projects.js";

/**
 * The pull requests of one piece of work, which may span several of the project's repos (see
 * multi-repo.ts): opening one in each changed repo, following them as one, and closing them. The
 * repo the work started in comes last everywhere: its pull request closes the issue, so it merges
 * once the others are in.
 */

/** Minutes a commit may have no checks at all before that counts as "this repo has none". */
export const NO_CHECKS_MIN = 10;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export interface WorkRepo {
  connector: string;
  repo: string;
  branch: string;
  home: boolean;
}

/** Calls a code connection's tool. */
export type CallTool = (connector: string, tool: string, input: Record<string, unknown>) => Promise<unknown>;

/** The branch name a shared branch has in the project's other repos (sdlc/issue-12 → sdlc/issue-12-my-game). */
export const otherBranch = (branch: string, homeRepo: string) => `${branch}-${repoDirName(homeRepo)}`;

/** The repos work on a shared branch may have touched, the others first and its home last. */
export function workRepos(p: ProjectConfig | undefined, home: { connector: string; repo: string }, branch: string): WorkRepo[] {
  const others = (p?.workspace?.repos ?? []).filter((r) => !(same(r.repo, home.repo) && r.connector === home.connector) && atLeast(r.access, "pr"));
  return [...others.map((r) => ({ connector: r.connector, repo: r.repo, branch: otherBranch(branch, home.repo), home: false })), { ...home, branch, home: true }];
}

// ── opening ──

export interface ChangedRepo {
  connector: string;
  repo: string;
  branch: string;
  base?: string;
}

export interface OpenedPr {
  repo: string;
  ref: string;
  url: string;
  branch: string;
  connector: string;
}

/** A pull request's text: yours, what it belongs to, and, across repos, which the others are. */
export function prBody(o: { body: string; closes?: string; last: boolean; repo: string; repos: string[]; opened: OpenedPr[] }): string {
  const rest = o.repos.filter((r) => r !== o.repo).map((r) => o.opened.find((x) => x.repo === r)?.ref ?? r);
  return [
    o.body.trim(),
    rest.length ? `This change spans several repos. It goes with ${rest.join(", ")}${o.last ? ", and merges last" : ""}.` : "",
    // Only the one that merges last closes the issue: "Closes" works across repos, so the others mustn't say it.
    o.closes ? `${o.last ? "Closes" : "Part of"} ${o.closes}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Opens (or finds) a pull request in each changed repo: the others first, the first of `changed` (the work's home) last. */
export async function openPrs(o: {
  changed: ChangedRepo[];
  title: string;
  body: string;
  draft: boolean;
  closes?: string;
  call: CallTool;
  opened: (connector: string, input: Record<string, unknown>, result: unknown) => Promise<void>;
  /** Whether the project lets it turn auto-merge off there. */
  mayMerge: (connector: string, repo: string) => boolean;
  log: (text: string) => void;
}): Promise<OpenedPr[]> {
  const order = [...o.changed.slice(1), o.changed[0]!];
  const out: OpenedPr[] = [];
  for (const c of order) {
    const last = c === order.at(-1);
    const input = { repo: c.repo, head: c.branch, ...(c.base ? { base: c.base } : {}), title: o.title, body: prBody({ body: o.body, closes: o.closes, last, repo: c.repo, repos: order.map((x) => x.repo), opened: out }), draft: o.draft };
    const r = (await o.call(c.connector, "create_pr", input)) as { ref: string; url: string; existing?: boolean };
    await o.opened(c.connector, input, r);
    if (r.existing && !o.draft) await o.call(c.connector, "mark_pr_ready", { ref: r.ref });
    if (r.existing && order.length > 1) {
      // Turned on while it was the only one, it would merge by itself, out of order.
      const now = (await o.call(c.connector, "get_pr", { ref: r.ref })) as PRSummary;
      if (now.autoMerge && o.mayMerge(c.connector, c.repo)) {
        await o.call(c.connector, "disable_auto_merge", { ref: r.ref });
        o.log(`turned auto-merge off for ${r.ref}: the change spans several repos, and they merge in order`);
      } else if (now.autoMerge) o.log(`${r.ref} has auto-merge on, which the project doesn't let Night Shift turn off: it may merge before the others`);
    }
    out.push({ repo: c.repo, ref: r.ref, url: r.url, branch: c.branch, connector: c.connector });
  }
  return out;
}

// ── following ──

export interface TrackedPr {
  connector: string;
  repo: string;
  ref: string;
  home: boolean;
  /** Since when its head commit has had no checks at all. */
  bare?: { head: string; since: number };
}

export interface WatchState {
  prs: TrackedPr[];
  /** The ones seen merged. */
  merged: string[];
}

export type Seen = PRSummary & { repo: string; home: boolean; passed: boolean };

export interface WatchResult extends PRSummary {
  repo: string;
  /** Every open one can merge, and this is the one to merge now. */
  ready: boolean;
  count: number;
  /** How many are still open. */
  left: number;
  merged: string[];
  /** One was closed without merging while others are open or have merged. */
  partial: boolean;
  /** Where the set stands, in words; empty for one pull request. */
  progress: string;
}

const failing = (p: Seen) => p.mergeable === "CONFLICTING" || p.checks === "FAILURE" || p.checks === "ERROR" || p.mergeState === "BEHIND" || p.draft;

/** Some of the change was closed without merging, and some of it wasn't. */
export const isPartial = (prs: Pick<Seen, "state">[]) => prs.some((p) => p.state === "CLOSED") && prs.some((p) => p.state !== "CLOSED");

/**
 * The pull request to act on now. `prs` are in merge order, the home one last. One that needs
 * something comes before any merge, so nothing merges until all of them could.
 */
export function nextPr(prs: Seen[]): { pr: Seen; ready: boolean } {
  const open = prs.filter((p) => p.state === "OPEN");
  const home = prs.find((p) => p.home) ?? prs.at(-1)!;
  // Closed without merging while others wait, or are in already: somebody has to say what happens to the change.
  if (isPartial(prs)) return { pr: prs.find((p) => p.state === "CLOSED")!, ready: false };
  if (!open.length) return { pr: home, ready: false };
  const stuck = open.find(failing);
  if (stuck) return { pr: stuck, ready: false };
  const waiting = open.find((p) => p.mergeable !== "MERGEABLE" || !p.passed);
  if (waiting) return { pr: waiting, ready: false };
  return { pr: open[0]!, ready: !open[0]!.autoMerge };
}

export function progressOf(prs: Seen[]): string {
  if (prs.length < 2) return "";
  const list = (s: PRSummary["state"]) => prs.filter((p) => p.state === s).map((p) => p.ref).join(", ");
  return [
    list("MERGED") ? `Already merged: ${list("MERGED")}.` : "None of its pull requests has merged.",
    list("OPEN") ? `Still open: ${list("OPEN")}.` : "",
    list("CLOSED") ? `Closed without merging: ${list("CLOSED")}.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Reads every pull request of the work and says which one to act on. */
export async function watchPrs(o: { repos: WorkRepo[]; state?: WatchState; seed?: string; find: boolean; call: CallTool; now: number }): Promise<{ result: WatchResult; state: WatchState }> {
  const before = o.state ?? { prs: [], merged: [] };
  const merged = new Set(before.merged);
  const tracked: TrackedPr[] = [];
  const seen: Seen[] = [];
  for (const r of o.repos) {
    const was = before.prs.find((t) => same(t.repo, r.repo) && t.connector === r.connector);
    const found = o.find ? ((await o.call(r.connector, "find_pr", { repo: r.repo, branch: r.branch })) as PRSummary | null) : null;
    // A stranger's fork can use any branch name: only a branch of the repo itself is this work's.
    const open = found && !found.fromFork ? found : null;
    const ref = open?.ref ?? was?.ref ?? (r.home ? o.seed : undefined);
    if (!ref) continue;
    const { body: _, ...now } = (open ?? (await o.call(r.connector, "get_pr", { ref }))) as PRSummary & { body?: unknown };
    const bare = now.checks ? undefined : was?.bare?.head === now.head ? was.bare : { head: now.head, since: o.now };
    tracked.push({ connector: r.connector, repo: r.repo, ref: now.ref, home: r.home, ...(bare ? { bare } : {}) });
    if (now.state === "MERGED") merged.add(now.ref);
    seen.push({ ...now, repo: r.repo, home: r.home, passed: now.checks === "SUCCESS" || (!!bare && o.now - bare.since >= NO_CHECKS_MIN * 60_000) });
  }
  if (!seen.length) throw new Error(`There's no pull request to watch from ${o.repos.map((r) => `${r.branch} in ${r.repo}`).join(", ")}`);
  const { pr, ready } = nextPr(seen);
  const { home: _h, passed: _p, ...summary } = pr;
  return {
    result: { ...summary, ready, count: seen.length, left: seen.filter((p) => p.state === "OPEN").length, merged: [...merged], partial: isPartial(seen), progress: progressOf(seen) },
    state: { prs: tracked, merged: [...merged] },
  };
}

// ── closing ──

/**
 * Closes the work's open pull requests without merging, the home one last, and deletes their branches.
 * `kept`: branches someone pushed to after the pull request was read, which stay.
 */
export async function closePrs(o: { repos: WorkRepo[]; comment?: string; deleteBranches: boolean; call: CallTool }): Promise<{ closed: string[]; deleted: string[]; kept?: string[] }> {
  const closed: string[] = [];
  const deleted: string[] = [];
  const kept: string[] = [];
  for (const r of o.repos) {
    const pr = (await o.call(r.connector, "find_pr", { repo: r.repo, branch: r.branch })) as PRSummary | null;
    const own = pr && !pr.fromFork ? pr : null;
    if (own) {
      await o.call(r.connector, "close_pr", { ref: own.ref, ...(o.comment ? { comment: o.comment } : {}) });
      closed.push(own.ref);
    }
    if (o.deleteBranches) {
      const d = (await o.call(r.connector, "delete_branch", { repo: r.repo, branch: r.branch, ...(own?.head ? { sha: own.head } : {}) })) as { deleted?: string | null } | null;
      (d?.deleted === null ? kept : deleted).push(`${r.repo}@${r.branch}`);
    }
  }
  return { closed, deleted, ...(kept.length ? { kept } : {}) };
}
