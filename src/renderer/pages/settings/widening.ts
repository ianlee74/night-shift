import type { Access, Workspace } from "../../../shared/workspace.js";

/** What a change to a project's boundary lets its pipelines do that they couldn't before, in plain words. Empty: nothing. */

const ORDER: Access[] = ["read", "branch", "push", "pr", "merge"];
const SAYS: Record<Access, string> = { read: "read it", branch: "make branches in it", push: "push branches to it", pr: "open pull requests in it", merge: "merge pull requests in it" };

const same = (a: { connector: string; repo: string }, b: { connector: string; repo: string }) => a.connector === b.connector && a.repo.toLowerCase() === b.repo.toLowerCase();

export function widened(before: Workspace | undefined, after: Workspace | undefined, names: { connector(id: string): string; provider(id: string): string }): string[] {
  // No boundary already reaches everything; setting one can only narrow it (what it adds to runs is listed below).
  if (!after) return before ? ["Use every connection, repo and folder, with every access Night Shift has: the boundary goes away."] : [];
  const out: string[] = [];
  if (before) {
    for (const r of after.repos) {
      const was = before.repos.find((x) => same(x, r));
      if (!was) out.push(`Reach the repo ${r.repo}, and ${SAYS[r.access]}.`);
      else if (ORDER.indexOf(r.access) > ORDER.indexOf(was.access)) out.push(`Go further in the repo ${r.repo}: ${SAYS[r.access]}.`);
    }
    for (const f of after.folders) {
      const was = before.folders.find((x) => x.path === f.path);
      if (!was) out.push(`${f.write ? "Read and change" : "Read"} the folder ${f.path}.`);
      else if (f.write && !was.write) out.push(`Change files in the folder ${f.path}, not only read them.`);
    }
    const reached = new Set([...before.connectors, ...before.repos.map((r) => r.connector)]);
    for (const c of after.connectors) if (!reached.has(c)) out.push(`Use the connection ${names.connector(c)}.`);
    const accounts = before.providers ?? [];
    const now = after.providers ?? [];
    if (accounts.length && !now.length) out.push("Use any AI account.");
    else if (accounts.length) for (const p of now) if (!accounts.includes(p)) out.push(`Use the AI account ${names.provider(p)}.`);
  }
  for (const s of after.shell) if (!before?.shell.includes(s)) out.push(`Run the command ${s} on this PC.`);
  if (after.worktrees.setup && after.worktrees.setup !== before?.worktrees.setup) out.push(`Run ${after.worktrees.setup} in each new worktree.`);
  for (const r of after.repos) if (r.setup && r.setup !== before?.repos.find((x) => same(x, r))?.setup) out.push(`Run ${r.setup} in each new worktree of ${r.repo}.`);
  return out;
}
