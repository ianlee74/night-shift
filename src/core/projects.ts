import { spawn, execFile } from "node:child_process";
import path from "node:path";
import { maskOf } from "../shared/mask.js";
import { cant } from "./step-errors.js";
import { REPO_ACCESS, type ProjectConfig, type RepoAccess } from "./config.js";

/**
 * What a project's workspace allows: the one place the engine, the gateway and the Projects page
 * read it from, so what the page previews is what runs get. A project without a workspace limits
 * nothing (every rule here then answers as Night Shift did before projects had workspaces).
 */

export const DEFAULT_BRANCH_PREFIX = "night-shift/";

export const ACCESS_LABEL: Record<RepoAccess, string> = { read: "read", branch: "branch", push: "push", pr: "open PR", merge: "merge" };

export const atLeast = (have: RepoAccess, need: RepoAccess) => REPO_ACCESS.indexOf(have) >= REPO_ACCESS.indexOf(need);

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** How far the project's steps may go in a repo: "merge" without a workspace, null when the repo isn't in it. */
export function repoAccess(p: ProjectConfig | undefined, connector: string, repo: string): RepoAccess | null {
  if (!p?.workspace) return "merge";
  return p.workspace.repos.find((r) => r.connector === connector && same(r.repo, repo))?.access ?? null;
}

/** Throws, saying what to change, when the project doesn't let its steps do `what` (needing `need`) in a repo. */
export function needAccess(p: ProjectConfig | undefined, connector: string, repo: string, need: RepoAccess, what: string) {
  const have = repoAccess(p, connector, repo);
  if (have && atLeast(have, need)) return;
  const fix = "Change it in Projects → Settings.";
  if (!have) throw cant(`${repo} isn't in the project ${p!.name}, so its steps can't ${what}. ${fix}`);
  throw cant(`The project ${p!.name} lets its steps ${ACCESS_LABEL[have]} in ${repo}, and ${what} needs ${ACCESS_LABEL[need]}. ${fix}`);
}

/** Whether the project's pipelines may use a connection. */
export function connectorAllowed(p: ProjectConfig | undefined, connector: string): boolean {
  if (!p?.workspace) return true;
  return p.workspace.connectors.includes(connector) || p.workspace.repos.some((r) => r.connector === connector);
}

export function notAllowedMessage(p: ProjectConfig, connectorName: string) {
  return `The project ${p.name} can't use ${connectorName}. Add it to the project in Projects → Settings, or move the pipeline to another project.`;
}

/** The AI accounts a project is limited to, or null when it isn't limited (no workspace, or an empty list). */
export function allowedProviders(p: ProjectConfig | undefined): string[] | null {
  const l = p?.workspace?.providers;
  return l && l.length ? l : null;
}

export function providerAllowed(p: ProjectConfig | undefined, id: string): boolean {
  const l = allowedProviders(p);
  return !l || l.includes(id);
}

export function providerNotAllowedMessage(p: ProjectConfig, name: string, allowedNames: string[]) {
  return `The project ${p.name} can't use ${name}: its AI accounts are ${allowedNames.join(", ")}. Change the step's Model, or the project's AI accounts in Projects → Settings.`;
}

/** What a project's pipelines use of a connection that can be narrowed (GitHub: its repos and their access). */
export function connectorUse(p: ProjectConfig | undefined, connector: string): { repos: { repo: string; access: RepoAccess; path?: string; defaultBranch?: string }[] } | undefined {
  if (!p?.workspace) return undefined;
  return {
    repos: p.workspace.repos
      .filter((r) => r.connector === connector)
      .map((r) => ({ repo: r.repo, access: r.access, ...(r.path ? { path: r.path } : {}), ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}) })),
  };
}

export function branchPrefixOf(stepPrefix: string | undefined, p: ProjectConfig | undefined): string {
  return stepPrefix ?? p?.workspace?.worktrees.branchPrefix ?? DEFAULT_BRANCH_PREFIX;
}

/**
 * The folder an item's worktree goes in (the repo's own folder is made inside it). A project left
 * on the default ("data") uses the app's default worktree folder (Settings → App), one folder per
 * project inside it, or Night Shift's data folder when that isn't set.
 */
export function worktreeRoot(p: ProjectConfig | undefined, home: string, checkout: string | null, workId: number | string, stepId: string, appFolder?: string): string {
  const wt = p?.workspace?.worktrees;
  const leaf = `${workId}-${stepId}`;
  if (wt?.where === "folder" && wt.folder) return path.join(wt.folder, leaf);
  if (wt?.where === "beside" && checkout) return path.join(path.dirname(path.resolve(checkout)), `${path.basename(path.resolve(checkout))}.worktrees`, leaf);
  if (appFolder?.trim()) return p ? path.join(appFolder.trim(), p.id, leaf) : path.join(appFolder.trim(), leaf);
  return path.join(home, "workspaces", String(workId), stepId);
}

/** A folder as a Claude Code permission rule path: forward slashes; absolute POSIX paths start with //. */
export function rulePath(folder: string, platform: NodeJS.Platform = process.platform): string {
  const abs = (platform === "win32" ? path.win32.resolve(folder) : path.posix.resolve(folder)).replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? abs : `/${abs}`;
}

export interface RunAccess {
  tools: string[];
  allowed: string[];
  addDirs: string[];
  /** The folders besides the run's own it may change (for providers without path rules). */
  writeDirs: string[];
}

const READ_TOOLS = new Set(["Read", "Glob", "Grep"]);

/**
 * The tools and permission rules of an agent run in a project. With a workspace, file changes are
 * allowed only in the run's own folder and the folders marked read and write; reading is allowed
 * there, in the project's other folders and in its repos' checkouts (Read rules also cover Glob and
 * Grep; a bare `Read` would allow the whole disk). The project's folders are added to the run, and
 * its shell commands too unless the step lists its own tools.
 */
export function runAccess(p: ProjectConfig | undefined, tools: string[], ownTools: boolean, platform: NodeJS.Platform = process.platform): RunAccess {
  const ws = p?.workspace;
  if (!ws) return { tools: [...tools], allowed: [...tools], addDirs: [], writeDirs: [] };
  const shell = ownTools ? [] : ws.shell.map((s) => `Bash(${s})`);
  const all = [...tools, ...shell];
  const edits = all.some((t) => t === "Edit" || t === "Write");
  const allowed = all.filter((t) => t !== "Edit" && t !== "Write" && !READ_TOOLS.has(t));
  if (edits) allowed.push("Edit(./**)", ...ws.folders.filter((f) => f.write).map((f) => `Edit(${rulePath(f.path, platform)}/**)`));
  if (all.some((t) => READ_TOOLS.has(t))) allowed.push("Read(./**)");
  allowed.push(...[...ws.folders.map((f) => f.path), ...ws.repos.flatMap((r) => (r.path ? [r.path] : []))].map((d) => `Read(${rulePath(d, platform)}/**)`));
  return { tools: [...new Set(all)], allowed: [...new Set(allowed)], addDirs: ws.folders.map((f) => f.path), writeDirs: edits ? ws.folders.filter((f) => f.write).map((f) => f.path) : [] };
}

const WRITE_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

/**
 * A run whose folder is read only (an owner's checkout): file changes only in `scratch`, a folder of
 * its own outside the repo; the project's folders added read only, none of its shell commands.
 */
export function scratchAccess(p: ProjectConfig | undefined, tools: string[], scratch: string, platform: NodeJS.Platform = process.platform): RunAccess {
  const edits = tools.some((t) => WRITE_TOOLS.has(t.replace(/\(.*$/, "")));
  const base = runAccess(p, tools.filter((t) => !WRITE_TOOLS.has(t.replace(/\(.*$/, ""))), true, platform);
  return {
    tools: edits ? [...base.tools, "Edit", "Write"] : base.tools,
    allowed: edits ? [...base.allowed, `Edit(${rulePath(scratch, platform)}/**)`] : base.allowed,
    addDirs: [...base.addDirs, scratch],
    writeDirs: edits ? [scratch] : [],
  };
}

/** The project's variables plus its secrets (by name), for a run's environment. */
export function runEnv(p: ProjectConfig | undefined, secrets: Record<string, string>): Record<string, string> {
  return p?.workspace ? { ...p.workspace.env, ...secrets } : {};
}

/** The command run in a new worktree of one of the project's repos: the repo's own, else the project's. */
export function setupOf(p: ProjectConfig | undefined, connector: string | undefined, repo: string): string | undefined {
  const own = p?.workspace?.repos.find((r) => same(r.repo, repo) && (!connector || r.connector === connector))?.setup?.trim();
  return own || p?.workspace?.worktrees.setup?.trim() || undefined;
}

export interface SetupResult {
  ok: boolean;
  output: string;
  ms: number;
}

/** Replaces each secret value in a text with [secret], also where it's escaped, encoded or split over lines (see mask.ts). */
export function hideSecrets(text: string, values: string[]): string {
  return maskOf(values).text(text);
}

/** How much of a setup command's output is kept, from its end (characters). */
const OUTPUT_SHOWN = 8000;

/** Runs the project's setup command in a new worktree. Owner's text only; never item fields. Its output never shows `hide` (the project's secret values). */
export function runSetup(
  cmd: string,
  cwd: string,
  env: Record<string, string>,
  opts: { signal?: AbortSignal; timeoutMs?: number; hide?: string[] } = {},
): Promise<SetupResult> {
  const { signal, timeoutMs = 20 * 60_000, hide = [] } = opts;
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(cmd, { cwd, env: { ...process.env, ...env }, shell: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const mask = maskOf(hide);
    let out = "";
    // Some more than is shown, so a secret on the cut is still found whole.
    const add = (s: string) => {
      out = (out + s).slice(-(OUTPUT_SHOWN + mask.longest));
    };
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", add);
      stream.on("error", () => {});
    }
    const kill = () => {
      if (process.platform === "win32" && child.pid) execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
      else child.kill();
    };
    const timer = setTimeout(() => {
      out += `\n(stopped after ${Math.round(timeoutMs / 60_000)} minutes)`;
      kill();
    }, timeoutMs);
    const onAbort = () => kill();
    signal?.addEventListener("abort", onAbort, { once: true });
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ ok: false, output: hideSecrets(e.message, hide), ms: Date.now() - started });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ ok: code === 0 && !signal?.aborted, output: mask.text(out, Math.max(0, out.length - OUTPUT_SHOWN)).trim(), ms: Date.now() - started });
    });
  });
}

export interface PreviewRepo {
  repo: string;
  connector: string;
  path: string | null;
  defaultBranch: string;
}

/** What an agent step on one of the project's repos starts with: the Projects page's preview. */
export function preview(p: ProjectConfig, home: string, repo: PreviewRepo | null, secretNames: string[], appFolder?: string) {
  const ws = p.workspace;
  const access = repo ? repoAccess(p, repo.connector, repo.repo) : null;
  const prefix = branchPrefixOf(undefined, p);
  const root = worktreeRoot(p, home, repo?.path ?? null, "<item>", "<step>", appFolder);
  const folders = ws?.folders ?? [];
  const tools = runAccess(p, ["Read", "Glob", "Grep", "Edit", "Write"], false);
  return {
    cwd: repo ? path.join(root, repo.repo.slice(repo.repo.indexOf("/") + 1)) : root,
    branch: repo ? `${prefix}<item>-<title> from ${repo.defaultBranch}` : null,
    setup: (repo ? setupOf(p, repo.connector, repo.repo) : ws?.worktrees.setup) ?? null,
    write: ["the worktree", ...folders.filter((f) => f.write).map((f) => f.path)],
    read: folders.filter((f) => !f.write).map((f) => f.path),
    env: [...Object.keys(ws?.env ?? {}).map((k) => `${k}=${ws!.env[k]}`), ...secretNames.map((k) => `${k}=•••• (secret)`)],
    shell: ws?.shell ?? [],
    may: repo && access ? REPO_ACCESS.filter((l) => atLeast(access, l)).map((l) => ACCESS_LABEL[l]) : [],
    allowed: tools.allowed,
  };
}
