import fs from "node:fs";
import path from "node:path";
import { stringify as stringifyYaml } from "yaml";
import { git as ownGit } from "../github/exec.js";
import { addWorktree, removeWorktree, repoDirName, safeBranch } from "../github/worktrees.js";
import type { ProjectBackup, ProjectConfig } from "./config.js";
import type { PipelineConfig } from "./graph.js";
import type { Registry } from "./modules.js";
import { exportable } from "./samples.js";
import { refuseSecrets } from "./secret-scan.js";
import type { Store } from "./store.js";
import { FILE_FORMAT } from "./template-upgrade.js";

/**
 * Backing a project up to a Git repo: its configuration as YAML files in a folder of a repo the
 * owner already has. The files are the same `nightShift: 3` documents Export makes, so a pipeline
 * comes back with Import. A backup is a pure function of the database: each run rebuilds the
 * folder, so nothing is merged and an unchanged project makes no commit.
 */

// ───────────────────────── what is written ─────────────────────────

/** The connections a pipeline uses: its triggers', its steps', their grants' and workspaces'. */
export const connectorsOf = (p: PipelineConfig) =>
  new Set(
    [
      ...p.triggers.map((t) => t.connector),
      ...p.steps.flatMap((st) => [st.connector, ...st.grants.map((g) => g.connector), st.workspace?.type === "git" || st.workspace?.type === "repo" ? st.workspace.connector : undefined]),
    ].filter((x): x is string => !!x),
  );

/**
 * A pipeline with the connections and presets it uses, as an Export document. `saved` is every secret name there is.
 * Refused (`ExportRefused`) when a value in it looks like a key or token.
 */
export function exportDoc(s: Pick<Store, "getConfig">, registry: Registry, saved: string[], p: PipelineConfig, version?: string, done = "exported") {
  const connectors = [...connectorsOf(p)].map((id) => s.getConfig("connector", id)).filter((c) => !!c);
  const secrets: { scope: string; id: string; name: string }[] = [];
  for (const c of connectors)
    for (const name of new Set([...(registry.connectors.get(c.type)?.secrets ?? []), ...saved.filter((n) => n.startsWith(`connector:${c.id}:`)).map((n) => n.slice(`connector:${c.id}:`.length))]))
      secrets.push({ scope: "connector", id: c.id, name });
  const presets = [...new Set(p.steps.map((st) => st.preset?.id).filter((x): x is string => !!x))].map((id) => s.getConfig("preset", id)).filter((x) => !!x);
  refuseSecrets({ connections: Object.fromEntries(connectors.map((c) => [c.id, c.config])), presets, pipeline: p }, p.name, done);
  const doc = { nightShift: FILE_FORMAT, connectors, presets, pipelines: [{ ...exportable(p), running: false }], secrets, ...(version ? { versions: { [p.id]: version } } : {}) };
  return { doc, yaml: stringifyYaml(doc), secrets };
}

/** The folder in the repo, with forward slashes and no outer slashes. */
export function backupFolder(p: Pick<ProjectConfig, "id" | "backup">): string {
  const f = (p.backup?.folder ?? "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return f || `night-shift/${p.id}`;
}

export interface BackupInput {
  project: ProjectConfig;
  /** One Export document (YAML) per pipeline id. */
  pipelines: Map<string, string>;
  budgets: unknown[];
  /** Names of the project's own secrets. */
  secretNames: string[];
}

const README = (p: ProjectConfig) =>
  `# ${p.name}: Night Shift backup

This folder is a backup of the Night Shift project "${p.name}" (\`${p.id}\`). Night Shift writes it
and keeps it up to date, so any edit made here is overwritten by the next backup.

- \`project.yaml\`: the project's settings, its budgets and the names of its secrets (never their values).
- \`pipelines/<id>.yaml\`: one file per pipeline, with the connections and presets it uses.

To bring a pipeline back, open **Pipelines → New pipeline → Import a file** in Night Shift and pick its file, or run
\`ns pipeline import <file>\`. The project's own settings are entered again by hand.
`;

/** Every file of the backup, by path inside the folder. Pure: the same input gives the same bytes. */
export function backupFiles(i: BackupInput): Map<string, string> {
  const out = new Map<string, string>();
  const secrets = [...new Set(i.secretNames)].sort().map((name) => ({ scope: "project", id: i.project.id, name }));
  out.set("project.yaml", stringifyYaml({ nightShift: FILE_FORMAT, project: i.project, budgets: i.budgets, secrets }));
  for (const id of [...i.pipelines.keys()].sort()) out.set(`pipelines/${id}.yaml`, i.pipelines.get(id)!);
  out.set("README.md", README(i.project));
  return out;
}

/** The files for a project, read from the stores. */
export async function projectFiles(d: { store: Store; registry: Registry; secrets: { list(): Promise<string[]> }; budgets: () => { scope: string; target?: string }[] }, project: ProjectConfig) {
  const saved = (await d.secrets.list()).slice().sort();
  const pipelines = new Map<string, string>();
  for (const p of d.store.listConfig("pipeline")) if (p.project === project.id) pipelines.set(p.id, exportDoc(d.store, d.registry, saved, p, undefined, "backed up").yaml);
  const prefix = `project:${project.id}:`;
  refuseSecrets({ project }, project.name, "backed up");
  return backupFiles({
    project,
    pipelines,
    budgets: d.budgets().filter((b) => b.scope === "project" && b.target === project.id),
    secretNames: saved.filter((n) => n.startsWith(prefix)).map((n) => n.slice(prefix.length)),
  });
}

// ───────────────────────── the git flow ─────────────────────────

export interface BackupState {
  at: number;
  ok: boolean;
  commit?: string;
  branch?: string;
  prUrl?: string;
  changed: string[];
  noChanges?: boolean;
  error?: string;
  /** Where the backup worktree is, and the checkout it was made from. */
  worktree?: string;
  checkout?: string;
}

export interface BackupEnv {
  home: string;
  clock(): number;
  callAsOwner(connector: string, tool: string, input: unknown): Promise<unknown>;
  connectorType(id: string): string | undefined;
  files(project: ProjectConfig): Promise<Map<string, string>>;
  log(line: string): void;
}

export const backupWorktree = (home: string, p: Pick<ProjectConfig, "id">, repo: string) => path.join(home, "backups", p.id, repoDirName(repo));

class Fail extends Error {}

async function git(dir: string, args: string[], opts: { input?: string; timeoutMs?: number; config?: string[] } = {}) {
  const r = await ownGit(["-C", dir, ...(opts.config ?? []).flatMap((c) => ["-c", c]), ...args], { input: opts.input, timeoutMs: opts.timeoutMs ?? 180_000 });
  return { ...r, text: r.stdout.trim(), err: r.stderr.trim().slice(0, 400) };
}

async function must(dir: string, args: string[], opts: Parameters<typeof git>[2] = {}) {
  const r = await git(dir, args, opts);
  if (r.code !== 0) throw new Fail(`git ${args[0]} failed: ${r.err || r.text.slice(0, 300)}`);
  return r.text;
}

// A push that lost a race with someone else's. Older git (2.45 here) says "failed to update ref"
// for a branch that moved while the push was under way; newer git (2.56 on the CI runner) rejects
// it with other wording, such as "incorrect old value provided" or "cannot lock ref".
const NOT_FAST_FORWARD = /non-fast-forward|\[rejected\]|fetch first|failed to update ref|incorrect old value|cannot lock ref|stale info|tip of your current branch is behind/i;

const stamp = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 13);

function describe(changes: string[]): string {
  return changes.join(", ");
}

/** Runs one backup of a project now. Never throws: the outcome (or the error) is the result. */
export async function runBackup(env: BackupEnv, project: ProjectConfig): Promise<BackupState> {
  const b = project.backup;
  const state: BackupState = { at: env.clock(), ok: false, changed: [] };
  try {
    if (!b) throw new Fail("The project has no backup settings.");
    return await backupOnce(env, project, b, state);
  } catch (e) {
    state.ok = false;
    state.error = (e as Error).message;
    return state;
  }
}

async function backupOnce(env: BackupEnv, project: ProjectConfig, b: ProjectBackup, state: BackupState): Promise<BackupState> {
  const checkout = b.path;
  if (!fs.existsSync(checkout) || (await git(checkout, ["rev-parse", "--git-dir"])).code !== 0) throw new Fail(`${checkout} isn't a git checkout. Set where ${b.repo} is checked out in Projects → Settings.`);
  const folder = backupFolder(project);
  for (const x of [b.branch, b.prBranch]) if (x && !safeBranch(x)) throw new Fail(`"${x}" isn't a branch name Night Shift will use.`);

  // The base: the branch named, or the repo's default branch.
  let base = b.branch?.trim() || "";
  if (!base) {
    try {
      base = ((await env.callAsOwner(b.connector, "repo_info", { repo: b.repo })) as { defaultBranch?: string }).defaultBranch ?? "";
    } catch {}
  }
  if (!base) base = (await git(checkout, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"])).text.replace(/^origin\//, "");
  if (!base || !safeBranch(base)) throw new Fail(`Couldn't tell which branch of ${b.repo} to back up to. Set Branch in the project's backup settings.`);

  // A detached worktree of its own, so the checkout and its branches are never touched.
  const dir = backupWorktree(env.home, project, b.repo);
  state.worktree = dir;
  state.checkout = checkout;
  if (!fs.existsSync(path.join(dir, ".git"))) {
    await git(checkout, ["worktree", "prune"]);
    fs.rmSync(dir, { recursive: true, force: true });
    try {
      await addWorktree({ checkout, dir, defaultBranch: base });
    } catch (e) {
      throw new Fail((e as Error).message.replace(/^git fetch failed in .*?: /, `Couldn't fetch ${b.repo} from ${checkout}: `));
    }
  }
  const who = {
    name: (await git(checkout, ["config", "user.name"])).text,
    email: (await git(checkout, ["config", "user.email"])).text,
  };
  const ci = env.connectorType(b.connector) === "azure-devops";

  let target = b.mode === "pr" ? b.prBranch?.trim() || `night-shift/backup-${project.id}` : base;
  let prOpen = false;
  let renamed = false;
  let last = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    // Start clean: a failed run may have left files staged. Only this worktree is ever reset.
    await must(dir, ["reset", "--hard", "--quiet"]);
    await must(dir, ["clean", "-fdq"]);
    await must(dir, ["fetch", "--quiet", "origin"], { timeoutMs: 180_000 });
    if ((await git(dir, ["rev-parse", "--verify", "--quiet", `origin/${base}`])).code !== 0) throw new Fail(`${b.repo} has no branch ${base}.`);
    let from = `origin/${base}`;
    if (b.mode === "pr") {
      const found = await env.callAsOwner(b.connector, "find_pr", { repo: b.repo, branch: target });
      prOpen = !!found;
      if (found && (await git(dir, ["rev-parse", "--verify", "--quiet", `origin/${target}`])).code === 0) from = `origin/${target}`;
    }
    await must(dir, ["checkout", "--quiet", "--detach", from]);

    const files = await env.files(project);
    fs.rmSync(path.join(dir, folder), { recursive: true, force: true });
    for (const [rel, text] of files) {
      const f = path.join(dir, folder, rel);
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, text);
    }
    await must(dir, ["add", "-A", "--", folder]);
    if (!(await must(dir, ["status", "--porcelain", "--", folder]))) {
      state.ok = true;
      state.noChanges = true;
      state.branch = target;
      state.commit = await must(dir, ["rev-parse", "--short", "HEAD"]);
      return state;
    }
    const names = await must(dir, ["diff", "--cached", "--name-status", "--no-renames", "--", folder]);
    const changed = names
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        const [s, ...p] = l.split("\t");
        const rel = p.join("\t").slice(folder.length + 1);
        return `${rel} ${s === "A" ? "added" : s === "D" ? "removed" : "changed"}`;
      });
    state.changed = changed;
    const subject = `Night Shift: back up ${project.name}${b.noCi ? " [no ci]" : ""}`;
    const message = `${subject}\n\n${describe(changed)}\n${b.noCi && ci ? "\n***NO_CI***\n" : ""}`;
    await must(dir, ["commit", "--quiet", "--no-verify", "-F", "-"], { input: message, config: [...(who.name ? [`user.name=${who.name}`] : []), ...(who.email ? [`user.email=${who.email}`] : [])] });
    state.commit = await must(dir, ["rev-parse", "--short", "HEAD"]);

    const push = await git(dir, ["push", "--quiet", "origin", `HEAD:refs/heads/${target}`], { timeoutMs: 300_000 });
    if (push.code === 0) {
      state.ok = true;
      state.branch = target;
      break;
    }
    last = push.err;
    if (!NOT_FAST_FORWARD.test(push.err)) throw new Fail(`git push failed: ${push.err}`);
    // Someone else pushed. With no open pull request on the backup branch, it's an old branch left
    // behind: use a new name. Otherwise fetch, rebuild on top and try again. Never force.
    if (b.mode === "pr" && !prOpen && !renamed) {
      renamed = true;
      target = `${b.prBranch?.trim() || `night-shift/backup-${project.id}`}-${stamp(env.clock())}`;
    }
    if (attempt === 3) throw new Fail(`git push failed: ${last}`);
  }
  if (!state.ok) throw new Fail(`git push failed: ${last}`);

  if (b.mode === "pr") {
    const pr = (await env.callAsOwner(b.connector, "create_pr", {
      repo: b.repo,
      head: target,
      base,
      title: `Night Shift: back up ${project.name}${b.noCi ? " [no ci]" : ""}`,
      body: `Night Shift backed up the project "${project.name}" to \`${folder}/\`.\n\n${state.changed.map((c) => `- ${c}`).join("\n")}\n\nMade by Night Shift's project backup.`,
    })) as { url?: string };
    if (pr?.url) state.prUrl = pr.url;
  }
  return state;
}

/** Removes a project's backup worktree. Never forces: one with changes is kept. */
export async function removeBackupWorktree(home: string, p: ProjectConfig, checkout?: string) {
  const b = p.backup;
  const repo = b?.repo;
  if (!repo) return;
  const dir = backupWorktree(home, p, repo);
  const from = checkout ?? b.path;
  if (!fs.existsSync(dir)) return;
  const r = await removeWorktree(from, dir);
  if (r.removed) fs.rmSync(path.dirname(dir), { recursive: true, force: true });
}

// ───────────────────────── when it runs ─────────────────────────

const STATE_KEY = (id: string) => `backup.state.${id}`;

export interface BackupsDeps {
  store: Store;
  clock(): number;
  log(line: string): void;
  publish(topic: string, data: unknown): void;
  /** Runs a backup now and returns its state. */
  runner(project: ProjectConfig): Promise<BackupState>;
  /** True while the engine is shutting down: nothing starts. */
  stopping(): boolean;
  /** Where a project's backup worktree is, to remove it. */
  home: string;
  /** Removes a state setting. */
  dropState(key: string): void;
}

/** Debounce timers, a queue per backup checkout, and the saved status of each project's backup. */
export class Backups {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly inflight = new Set<Promise<unknown>>();
  private pipelineProject: Map<string, string | undefined> | null = null;
  private closed = false;

  constructor(private readonly d: BackupsDeps) {}

  private map() {
    if (!this.pipelineProject) this.pipelineProject = new Map(this.d.store.listConfig("pipeline").map((p) => [p.id, p.project]));
    return this.pipelineProject;
  }

  private enabled() {
    return this.d.store.listConfig("project").filter((p) => p.backup?.enabled);
  }

  /** A config row was saved or removed: back up the projects it is part of, after their wait. */
  touched(kind: string, id: string) {
    if (this.closed || this.d.stopping()) return;
    const hit = new Set<string>();
    const all = this.d.store.listConfig("project");
    if (kind === "project") hit.add(id);
    else if (kind === "pipeline") {
      const m = this.map();
      const before = m.get(id);
      const known = m.has(id);
      const now = this.d.store.getConfig("pipeline", id);
      if (now) m.set(id, now.project);
      else m.delete(id);
      if (!known && !now) for (const p of all) hit.add(p.id);
      if (before) hit.add(before);
      if (now?.project) hit.add(now.project);
    } else if (kind === "connector" || kind === "preset") {
      for (const p of this.d.store.listConfig("pipeline"))
        if (p.project && (kind === "connector" ? connectorsOf(p).has(id) : p.steps.some((s) => s.preset?.id === id))) hit.add(p.project);
    }
    for (const pid of hit) {
      const p = all.find((x) => x.id === pid);
      if (p?.backup?.enabled) this.schedule(p);
    }
  }

  /** Something every project may have changed (the budgets). */
  touchedAll() {
    if (this.closed || this.d.stopping()) return;
    for (const p of this.enabled()) this.schedule(p);
  }

  /** One backup per enabled project, once the app has started. A no-op when nothing changed. */
  startAll() {
    for (const p of this.enabled()) this.schedule(p, 0);
  }

  pending(id: string) {
    return this.timers.has(id);
  }

  state(id: string): BackupState | null {
    return this.d.store.setting<BackupState | null>(STATE_KEY(id), null);
  }

  status(id: string) {
    return { ...(this.state(id) ?? { at: 0, ok: false, changed: [], never: true }), pending: this.pending(id) };
  }

  private schedule(p: ProjectConfig, delay?: number) {
    const old = this.timers.get(p.id);
    if (old) clearTimeout(old);
    const t = setTimeout(() => {
      this.timers.delete(p.id);
      void this.enqueue(p.id);
    }, (delay ?? p.backup!.delaySec) * 1000);
    t.unref?.();
    this.timers.set(p.id, t);
    this.d.publish("backup.changed", { project: p.id, pending: true });
  }

  /** Runs a project's backup now, skipping the wait. */
  async now(id: string): Promise<BackupState> {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
    const r = await this.enqueue(id, true);
    if (!r) throw new Error("The project has no backup settings.");
    return r;
  }

  private enqueue(id: string, force = false): Promise<BackupState | null> {
    const p = this.d.store.getConfig("project", id);
    if (!p?.backup || (!force && !p.backup.enabled) || this.d.stopping()) return Promise.resolve(null);
    const key = path.resolve(p.backup.path).replace(/\\/g, "/").toLowerCase();
    const job = (this.queues.get(key) ?? Promise.resolve()).catch(() => {}).then(() => this.run(id));
    this.queues.set(key, job);
    this.inflight.add(job);
    void job.finally(() => (this.inflight.delete(job), this.queues.get(key) === job && this.queues.delete(key))).catch(() => {});
    return job;
  }

  private async run(id: string): Promise<BackupState | null> {
    const p = this.d.store.getConfig("project", id);
    if (!p?.backup || this.d.stopping()) return null;
    let s: BackupState;
    try {
      s = await this.d.runner(p);
    } catch (e) {
      s = { at: this.d.clock(), ok: false, changed: [], error: (e as Error).message };
    }
    // Settings never fire onConfig, so recording the status can't start another backup.
    this.d.store.setSetting(STATE_KEY(id), s);
    this.d.log(s.ok ? (s.noChanges ? `backup ${id}: no changes` : `backup ${id}: ${s.commit} to ${s.branch}`) : `backup ${id} failed: ${s.error}`);
    this.d.publish("backup.changed", { project: id, ok: s.ok, ...(s.error ? { error: s.error } : {}) });
    return s;
  }

  /** The project is gone, or its backup is off: no timer, no status. */
  forget(id: string) {
    const t = this.timers.get(id);
    if (t) clearTimeout(t);
    this.timers.delete(id);
    this.d.dropState(STATE_KEY(id));
  }

  /** Waits for backups that are running. */
  async idle() {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  close() {
    this.closed = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
  }
}
