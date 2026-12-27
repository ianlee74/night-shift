/** A project's boundary, as the Settings page and the host both draw it. */
export type Access = "read" | "branch" | "push" | "pr" | "merge";

export interface Workspace {
  repos: { connector: string; repo: string; access: Access; path?: string; defaultBranch?: string; setup?: string }[];
  folders: { path: string; write: boolean }[];
  connectors: string[];
  /** AI accounts the project's work may use. Empty: any. */
  providers: string[];
  worktrees: { where: "data" | "beside" | "folder"; folder?: string; branchPrefix?: string; setup?: string; max?: number; keepFailedDays?: number; required?: boolean };
  env: Record<string, string>;
  shell: string[];
}

/** The checkouts Night Shift knows, by lower-case owner/name. */
export type KnownCheckouts = Record<string, { path?: string; defaultBranch?: string }>;

/** What `seedWorkspace` and `connectionsOf` read of a pipeline. */
export interface SeedPipeline {
  steps?: { connector?: string; tool?: string; grants?: { connector: string }[]; workspace?: { type: string; connector?: string; repo?: string } }[];
  triggers?: { connector?: string }[];
}

/** The connections a pipeline uses: its triggers', its steps', what its steps' AI may use, and its steps' repos'. */
export const connectionsOf = (p: SeedPipeline): Set<string> =>
  new Set(
    [
      ...(p.triggers ?? []).map((t) => t.connector),
      ...(p.steps ?? []).flatMap((s) => [s.connector, ...(s.grants ?? []).map((g) => g.connector), s.workspace?.type === "git" || s.workspace?.type === "repo" ? s.workspace.connector : undefined]),
    ].filter((x): x is string => !!x),
  );

/**
 * A workspace that keeps a project's pipelines working: the connections they use now, and the
 * repos their git steps name. Other repos are added from what the code connection's account can reach.
 */
export function seedWorkspace(pipelines: SeedPipeline[], known: KnownCheckouts = {}): Workspace {
  const used = new Set(pipelines.flatMap((p) => [...connectionsOf(p)]));
  const repos: Workspace["repos"] = [];
  const merges = new Set<string>();
  for (const p of pipelines) for (const s of p.steps ?? []) if (s.connector && (s.tool === "merge_pr" || s.tool === "approve_pr")) merges.add(s.connector);
  for (const p of pipelines)
    for (const s of p.steps ?? [])
      if ((s.workspace?.type === "git" || s.workspace?.type === "repo") && s.workspace.connector && s.workspace.repo && !repos.some((r) => r.connector === s.workspace!.connector && r.repo.toLowerCase() === (s.workspace as { repo: string }).repo.toLowerCase()))
        repos.push({ connector: s.workspace.connector, repo: s.workspace.repo, access: merges.has(s.workspace.connector) ? "merge" : s.workspace.type === "repo" ? "read" : "pr", ...known[s.workspace.repo.toLowerCase()] });
  return { repos, folders: [], connectors: [...used], providers: [], worktrees: { where: "data" }, env: {}, shell: [] };
}
