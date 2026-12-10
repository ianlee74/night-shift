import { HIDDEN_TYPES } from "./search.js";

/** Looks up the work item types of an organization's projects (the projects of its repos). */

export interface WorkItemTypeInfo {
  name: string;
  description: string;
  /** The projects (of those checked) that have it. */
  projects: string[];
  /** In every project read. */
  inAll: boolean;
}
export interface WorkItemTypes {
  types: WorkItemTypeInfo[];
  /** The projects checked. */
  projects: string[];
  /** Projects whose types couldn't be read. */
  skipped: string[];
  /** More projects than the cap: only the first were checked. */
  truncated: boolean;
}

export const MAX_PROJECTS = 25;
const AT_ONCE = 4;

/** `impl` is a connector instance; only its `call` is used. */
export async function workItemTypes(impl: { call(tool: string, input: unknown): Promise<unknown> }): Promise<WorkItemTypes> {
  const repos = ((await impl.call("account_repos", {})) as { repo: string }[]) ?? [];
  const byProject = new Map<string, { name: string; repo: string }>();
  for (const { repo } of repos) {
    const name = repo.split("/")[0]!;
    if (!byProject.has(name.toLowerCase())) byProject.set(name.toLowerCase(), { name, repo });
  }
  const all = [...byProject.values()].sort((a, b) => a.name.localeCompare(b.name));
  const checked = all.slice(0, MAX_PROJECTS);
  const results: ({ name: string; description: string }[] | null)[] = new Array(checked.length).fill(null);
  let next = 0;
  const worker = async () => {
    while (next < checked.length) {
      const i = next++;
      try {
        results[i] = (await impl.call("list_issue_types", { repo: checked[i]!.repo })) as { name: string; description: string }[];
      } catch {
        results[i] = null;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, checked.length) }, worker));

  const hidden = new Set(HIDDEN_TYPES.map((t) => t.toLowerCase()));
  const found = new Map<string, WorkItemTypeInfo>();
  const skipped: string[] = [];
  const read: string[] = [];
  checked.forEach((p, i) => {
    const list = results[i];
    if (!list) return void skipped.push(p.name);
    read.push(p.name);
    for (const t of list) {
      const key = t.name.toLowerCase();
      if (hidden.has(key)) continue;
      const have = found.get(key) ?? { name: t.name, description: "", projects: [], inAll: false };
      if (!have.description && t.description) have.description = t.description;
      if (!have.projects.includes(p.name)) have.projects.push(p.name);
      found.set(key, have);
    }
  });
  const types = [...found.values()].map((t) => ({ ...t, inAll: read.length > 0 && t.projects.length === read.length }));
  types.sort((a, b) => Number(b.inAll) - Number(a.inAll) || a.name.localeCompare(b.name));
  return { types, projects: checked.map((p) => p.name), skipped, truncated: all.length > MAX_PROJECTS };
}
