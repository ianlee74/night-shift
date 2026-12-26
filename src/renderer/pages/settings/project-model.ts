import { useModules, type CodeHostInfo } from "./shared";
import type { Access, Workspace } from "../../../shared/workspace";

/** What the parts of a project's settings share: its shapes, what access means, and small helpers on repos. */

/** Whether a connection type is a code host (GitHub, Azure DevOps), so its repos can be the project's. GitHub counts before the module list loads. */
export function useCodeHosts() {
  const m = useModules();
  return (type?: string) => !!type && (type === "github" || !!m.data?.types.find((t) => t.kind === "connector" && t.name === type)?.codeHost);
}

const GITHUB_HOST: CodeHostInfo = { repoHint: "owner/name", repoPattern: "[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+", issueNoun: "issue" };

export const matches = (host: CodeHostInfo | undefined, repo: string) => new RegExp(`^(?:${(host ?? GITHUB_HOST).repoPattern})$`).test(repo);

export const ACCESS: { id: Access; label: string }[] = [
  { id: "read", label: "Read" },
  { id: "branch", label: "Branch" },
  { id: "push", label: "Push" },
  { id: "pr", label: "Open PR" },
  { id: "merge", label: "Merge" },
];

export const ACCESS_SAYS: Record<Access, string> = { read: "read only", branch: "branch", push: "branch, push", pr: "branch, push, open PR", merge: "up to merge" };

export interface Backup {
  enabled: boolean;
  connector: string;
  repo: string;
  path: string;
  branch?: string;
  folder?: string;
  mode: "commit" | "pr";
  prBranch?: string;
  noCi: boolean;
  delaySec: number;
}

export interface Project {
  id: string;
  name: string;
  description?: string;
  workspace?: Workspace;
  backup?: Backup;
}

export interface Connector {
  id: string;
  name: string;
  type: string;
}

/** What `project.repo-choices` gives: each code connection's reachable repos. */
export interface RepoChoices {
  connections: { connector: string; name: string; type?: string; host?: CodeHostInfo; repos: { repo: string; private: boolean; defaultBranch: string; path?: string }[]; error?: string }[];
  known: Record<string, { path?: string; defaultBranch?: string }>;
}

export interface Worktree {
  workId: number;
  step: string;
  title: string;
  stage: string;
  since: number;
  repo: string;
  branch: string;
  dir: string;
}

export interface Preview {
  repo: string | null;
  cwd: string;
  branch: string | null;
  setup: string | null;
  write: string[];
  read: string[];
  env: string[];
  shell: string[];
  may: string[];
}

export type Pick = { kind: "repo"; key: string } | { kind: "folder"; i: number } | { kind: "connector"; id: string } | { kind: "provider"; id: string } | { kind: "variables" } | { kind: "shell" } | { kind: "worktrees" };

export const CONFIG = ["config.changed", "app.ready"];

/** A short id from a name: lower-case letters, digits and dashes. */
export function slug(name: string, taken: string[]) {
  const base =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "project";
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export const short = (repo: string) => repo.slice(repo.indexOf("/") + 1);

/** Every connection in a workspace, once: the ones its repos come from, then the others. */
export type Account = { id: string; name: string; type: string };

export const services = (ws: Workspace) => [...new Set([...ws.repos.map((r) => r.connector), ...ws.connectors])];

export type NewRepo = { connector: string; repo: string; path?: string; defaultBranch?: string };

/** A repo added to a workspace: "Open PR" access, with the checkout Night Shift knows. */
export const withRepo = (ws: Workspace, r: NewRepo): Workspace["repos"] =>
  ws.repos.some((x) => repoKey(x) === repoKey(r)) ? ws.repos : [...ws.repos, { connector: r.connector, repo: r.repo, access: "pr", ...(r.path ? { path: r.path } : {}), ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}) }];

export const repoKey = (r: { connector: string; repo: string }) => `${r.connector}\n${r.repo.toLowerCase()}`;

/** A colour for a project's mark, from its id. */
export const hue = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

/** A repo entry without empty settings. */
export function clean<T extends { path?: string; defaultBranch?: string; setup?: string }>(r: T): T {
  const out = { ...r };
  if (!out.path?.trim()) delete out.path;
  if (!out.defaultBranch?.trim()) delete out.defaultBranch;
  if (!out.setup?.trim()) delete out.setup;
  return out;
}
