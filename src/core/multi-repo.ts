import fs from "node:fs";
import path from "node:path";
import { repoDirName } from "../github/worktrees.js";
import type { OwnTools } from "./bridge.js";
import type { ProjectConfig } from "./config.js";
import type { GitWorkspace } from "./git-workspace.js";
import { otherBranch } from "./item-prs.js";
import { atLeast, rulePath, type RunAccess } from "./projects.js";

/**
 * One item, several repos: an agent that starts in a worktree of one repo (its home) may take
 * another of the project's repos with the add_repo tool. The project's repo list is the approval.
 * The worktrees of an item sit side by side in one folder, so a run can use one made after it started.
 */

export const ADD_REPO_TOOL = "add_repo";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Another repo of the project, as an agent run sees it. */
export interface OtherRepo {
  connector: string;
  repo: string;
  /** Its local checkout (read only to agents). */
  path?: string;
  setup?: string;
  /** Where its worktree is, or would go. */
  dir: string;
  /** Whether add_repo may take it, else why not. */
  can: boolean;
  why?: string;
}

/** What a run that may span repos is given. */
export interface RepoSet {
  home: GitWorkspace;
  /** The folder the item's worktrees sit in. */
  root: string;
  others: OtherRepo[];
  /** The others it already has a worktree of. */
  have: GitWorkspace[];
  tool: OwnTools["own"] | null;
}

/** The project's repos besides the home one, with where each one's worktree goes under `root`. */
export function otherRepos(p: ProjectConfig | undefined, home: Pick<GitWorkspace, "repo" | "connector">, root: string): OtherRepo[] {
  const all = p?.workspace?.repos ?? [];
  const isHome = (r: { connector: string; repo: string }) => same(r.repo, home.repo) && (!home.connector || r.connector === home.connector);
  return all
    .filter((r) => !isHome(r))
    .map((r) => {
      // Two owners' repos of one name: the folder carries the owner too.
      const name = repoDirName(r.repo);
      const clash = all.some((x) => x !== r && same(repoDirName(x.repo), name));
      const folder = clash ? r.repo.replace(/[^A-Za-z0-9_.-]+/g, "-") : name;
      const why = !atLeast(r.access, "pr") ? "read only here: the project doesn't let steps open pull requests in it" : !r.path ? "no local checkout on this computer" : undefined;
      return { connector: r.connector, repo: r.repo, ...(r.path ? { path: r.path } : {}), ...(r.setup?.trim() ? { setup: r.setup.trim() } : {}), dir: path.join(root, folder), can: !why, ...(why ? { why } : {}) };
    });
}

/**
 * The branch an item uses in another repo. A shared branch's name (sdlc/issue-12) gets the home
 * repo's name, as the other repo may have an issue 12, and a branch for it, of its own.
 */
export function branchInOther(home: GitWorkspace): string {
  return home.shared ? otherBranch(home.branch, home.repo) : home.branch;
}

const slashed = (dir: string) => path.resolve(dir).replace(/\\/g, "/");

/** A `Bash(git add:*)` rule for a folder other than the run's own, with and without quotes round the path. */
function gitIn(rule: string, dir: string): string[] {
  const m = /^Bash\(git ([a-z][a-z-]*)(.*)\)$/.exec(rule);
  if (!m) return [];
  const d = slashed(dir);
  return [...(/\s/.test(d) ? [] : [`Bash(git -C ${d} ${m[1]}${m[2]})`]), `Bash(git -C "${d}" ${m[1]}${m[2]})`];
}

/**
 * A run's access, widened to the item's worktrees: edits by full path ("./" follows the agent's
 * `cd`), and the step's git commands in each with `git -C`. Other repos' checkouts are only read,
 * and never added as folders: in an added folder the step's git commands could commit.
 */
export function repoSetAccess(acc: RunAccess, set: RepoSet): RunAccess {
  const trees = [set.home.dir, ...set.others.filter((o) => o.can).map((o) => o.dir), ...set.have.map((h) => h.dir)];
  const roots = [...new Set([set.root, ...trees.filter((d) => path.relative(set.root, d).startsWith("..") || path.isAbsolute(path.relative(set.root, d)))])];
  const edits = acc.allowed.includes("Edit(./**)");
  const allowed = acc.allowed.flatMap((t) => (t === "Edit(./**)" ? roots.map((r) => `Edit(${rulePath(r)}/**)`) : [t, ...[...new Set(trees)].flatMap((d) => gitIn(t, d))]));
  allowed.push(...roots.map((r) => `Read(${rulePath(r)}/**)`));
  if (acc.allowed.some((t) => t === "Bash" || t.startsWith("Bash(git")))
    for (const o of set.others) if (o.path) allowed.push(...["show", "log"].flatMap((c) => gitIn(`Bash(git ${c}:*)`, o.path!)));
  for (const o of set.others) if (o.path) allowed.push(`Read(${rulePath(o.path)}/**)`);
  return {
    tools: acc.tools,
    allowed: [...new Set(allowed)],
    // Each worktree there is, itself too: only an added folder's own CLAUDE.md loads, not one below it.
    addDirs: [...new Set([...acc.addDirs, ...roots, ...set.have.map((h) => h.dir).filter((d) => fs.existsSync(d))])],
    writeDirs: edits ? [...new Set([...acc.writeDirs, ...roots])] : acc.writeDirs,
  };
}

/** What the run is told about the repos it may use. */
export function repoSetNote(set: RepoSet): string {
  const have = set.have.filter((h) => fs.existsSync(h.dir));
  const open = set.others.filter((o) => o.can && !have.some((h) => same(h.repo, o.repo) && h.connector === o.connector));
  const shut = set.others.filter((o) => !o.can);
  const read = set.others.filter((o) => o.path);
  return [
    `The work may span several of the project's repos. You start in ${set.home.repo} at ${slashed(set.home.dir)}.`,
    have.length ? `You also have worktrees of ${have.map((h) => `${h.repo} at ${slashed(h.dir)}`).join(", ")}.` : "",
    set.tool && open.length
      ? `When the change needs another repo, call the ${ADD_REPO_TOOL} tool with its name (${open.map((o) => o.repo).join(", ")}): it makes a worktree you can change and gives you its folder. The owner has approved these repos, so never ask; add only those you have to change.`
      : "",
    shut.length ? `You can't change ${shut.map((o) => `${o.repo} (${o.why})`).join(", ")}.` : "",
    have.length || (set.tool && open.length)
      ? "Commit in each repo you change. For git in any of them use the full folder path, as in git -C <folder> add <file> and then git -C <folder> commit, each a command of its own with the path written out, forward slashes, no shell variables; a cd and a git command together in one line may be refused."
      : "",
    read.length
      ? `To only read another repo, use its checkout, which is the owner's and read only: ${read.map((o) => `${o.repo} at ${slashed(o.path!)}`).join(", ")}. Its files may be out of date; git -C <checkout> show origin/<branch>:<file> reads what was last fetched.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** Several sets of Night Shift's own tools as one. */
export function joinTools(sets: (OwnTools["own"] | null | undefined)[]): OwnTools["own"] | null {
  const on = sets.filter((s): s is OwnTools["own"] => !!s);
  if (on.length < 2) return on[0] ?? null;
  return {
    list: () => on.flatMap((s) => s.list()),
    call: (name, args) => {
      const s = on.find((x) => x.list().some((t) => t.name === name));
      if (!s) throw new Error(`No tool "${name}" in this run`);
      return s.call(name, args);
    },
  };
}
