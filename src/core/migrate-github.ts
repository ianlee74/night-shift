import type { Store } from "./store.js";
import type { ProjectWorkspace, RepoAccess } from "./config.js";

/**
 * A GitHub connection used to list its repos, each with a local checkout and main branch. Now the
 * connection is only the account and repos belong to projects. Run at start: moves each old repo
 * list to where it's used, then drops it from the connection.
 *
 * - A project with a boundary gets the local checkout and branch on the repos it already has.
 * - A project without one, whose pipelines use the connection, gets a boundary made from what its
 *   pipelines use: the connection's repos and its other connections, as the Projects page suggests.
 * - Pipelines in no project that use the connection go into a new project for it.
 * - Every checkout is also kept in the "github.checkouts" setting, so adding the repo to a project
 *   later fills in its folder.
 */

interface OldRepo {
  repo: string;
  default?: boolean;
  path?: string;
  defaultBranch?: string;
}

type Pipeline = {
  id: string;
  project?: string;
  triggers?: { connector?: string }[];
  steps?: { connector?: string; tool?: string; grants?: { connector: string }[]; workspace?: { type?: string; connector?: string } }[];
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function uses(p: Pipeline): { all: Set<string>; merges: Set<string> } {
  const all = new Set<string>();
  const merges = new Set<string>();
  for (const t of p.triggers ?? []) if (t.connector) all.add(t.connector);
  for (const s of p.steps ?? []) {
    if (s.connector) all.add(s.connector);
    if (s.connector && (s.tool === "merge_pr" || s.tool === "approve_pr")) merges.add(s.connector);
    for (const g of s.grants ?? []) all.add(g.connector);
    if ((s.workspace?.type === "git" || s.workspace?.type === "repo") && s.workspace.connector) all.add(s.workspace.connector);
  }
  return { all, merges };
}

export function migrateGitHubRepos(store: Store, log: (m: string) => void = () => {}): void {
  const old = new Map<string, OldRepo[]>();
  const connectors = store.listConfig("connector");
  for (const c of connectors) {
    const repos = (c.config as { repos?: OldRepo[] } | undefined)?.repos;
    // The old default repo goes first: a project's first repo is the one steps use when they name none.
    if (c.type === "github" && Array.isArray(repos)) old.set(c.id, repos.filter((r) => r && typeof r.repo === "string").sort((a, b) => Number(!!b.default) - Number(!!a.default)));
  }
  if (!old.size) return;

  const checkouts = { ...store.setting<Record<string, { path?: string; defaultBranch?: string }>>("github.checkouts", {}) };
  for (const repos of old.values())
    for (const r of repos) if (r.path || r.defaultBranch) checkouts[r.repo.toLowerCase()] = { ...(r.path ? { path: r.path } : {}), ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}) };
  store.setSetting("github.checkouts", checkouts);

  const typeOf = (id: string) => connectors.find((c) => c.id === id)?.type;
  const pipelines = store.listConfig("pipeline") as unknown as Pipeline[];
  const boundary = (ps: Pipeline[]): ProjectWorkspace | null => {
    const all = new Set<string>();
    const merges = new Set<string>();
    for (const p of ps) {
      const u = uses(p);
      u.all.forEach((x) => all.add(x));
      u.merges.forEach((x) => merges.add(x));
    }
    const gh = [...all].filter((id) => old.has(id));
    if (!gh.length) return null;
    const repos = gh.flatMap((id) =>
      old.get(id)!.map((r) => ({
        connector: id,
        repo: r.repo,
        access: (merges.has(id) ? "merge" : "pr") as RepoAccess,
        ...(r.path ? { path: r.path } : {}),
        ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}),
      })),
    );
    return { repos, folders: [], connectors: [...all].filter((id) => typeOf(id) !== "github"), providers: [], worktrees: { where: "data" }, env: {}, shell: [] };
  };

  for (const p of store.listConfig("project")) {
    if (p.workspace) {
      let changed = false;
      const repos = p.workspace.repos.map((r) => {
        const o = old.get(r.connector)?.find((x) => same(x.repo, r.repo));
        if (!o || (r.path && r.defaultBranch) || (!o.path && !o.defaultBranch)) return r;
        changed = true;
        return { ...r, ...(!r.path && o.path ? { path: o.path } : {}), ...(!r.defaultBranch && o.defaultBranch ? { defaultBranch: o.defaultBranch } : {}) };
      });
      if (changed) store.putConfig("project", { ...p, workspace: { ...p.workspace, repos } });
      continue;
    }
    const ws = boundary(pipelines.filter((x) => x.project === p.id));
    if (ws) {
      store.putConfig("project", { ...p, workspace: ws });
      log(`GitHub repos moved: project ${p.name} now has ${ws.repos.map((r) => r.repo).join(", ")} (from its GitHub connection).`);
    }
  }

  for (const [id, repos] of old) {
    const loose = pipelines.filter((p) => !p.project && uses(p).all.has(id));
    if (loose.length && repos.length) {
      const name = connectors.find((c) => c.id === id)?.name ?? id;
      let pid = `${id}-repos`.slice(0, 60);
      for (let n = 2; store.getConfig("project", pid); n++) pid = `${id}-repos-${n}`.slice(0, 63);
      const ws = boundary(loose)!;
      store.putConfig("project", { id: pid, name: `${name} repos`, description: `Made when ${name} stopped listing repos: its repos and the pipelines that used them.`, workspace: ws });
      for (const p of loose) {
        const raw = store.getConfig("pipeline", p.id) as unknown as Record<string, unknown> & { id: string };
        if (raw && !raw.project) store.putConfig("pipeline", { ...raw, project: pid });
      }
      log(`GitHub repos moved: new project "${name} repos" has ${repos.map((r) => r.repo).join(", ")} and ${loose.length} pipeline(s).`);
    }
  }

  for (const c of store.listConfig("connector")) {
    if (!old.has(c.id)) continue;
    const { repos: _gone, ...rest } = (c.config ?? {}) as Record<string, unknown>;
    store.putConfig("connector", { ...c, config: rest });
  }
}
