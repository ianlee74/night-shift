import type { ToolDef } from "../sdk/index.js";

/**
 * The code-host contract: what every code-hosting connector (GitHub, Azure DevOps) offers, under
 * the same tool names, with the same inputs and the same result shapes. A pipeline built on one
 * moves to another by pointing its steps, triggers and git workspaces at the other connection;
 * rules on results (`state == 'MERGED'`, `mergeable == 'CONFLICTING'`) and item data
 * (`data.kind`, `data.labels`) keep working, because each host maps its own values onto these.
 *
 * - An issue is the host's work tracking item: a GitHub issue, an Azure Boards work item.
 * - A repo is named the host's way: owner/name on GitHub, project/repo on Azure DevOps.
 * - Refs name an issue or a pull request; each host has its own forms and reads them back.
 *
 * The engine relies on `repos`, `repo_info`, `account_repos`, `co_author` and `delete_branch`
 * (git workspaces, `git-push`, the Projects page); `CODE_HOST_TOOLS` lists the common tools, and a test
 * checks that every code host has these tools with these inputs.
 */

/** How far a project's steps may go in one of its repos. Each level includes the ones before it. */
export type ProjectAccess = "read" | "branch" | "push" | "pr" | "merge";
export const LEVELS: ProjectAccess[] = ["read", "branch", "push", "pr", "merge"];
/** What a write tool needs of a project's repo. Issue and comment tools need nothing more. */
export const NEEDS: Record<string, ProjectAccess> = {
  delete_branch: "push",
  update_pr_branch: "push",
  create_pr: "pr",
  close_pr: "pr",
  mark_pr_ready: "pr",
  approve_pr: "merge",
  merge_pr: "merge",
  enable_auto_merge: "merge",
  disable_auto_merge: "merge",
};
export const LEVEL_LABEL: Record<ProjectAccess, string> = { read: "read", branch: "branch", push: "push", pr: "open PR", merge: "merge" };

/** A repo a pipeline may use: one of its project's, or (outside a project boundary) any the account can reach. */
export interface RepoEntry {
  repo: string;
  short: string;
  default: boolean;
  /** This machine's checkout of the repo (set on the project's repo), for builds and research runs. */
  path?: string;
  defaultBranch?: string;
}

/** What an issue reads as, on every host. */
export interface IssueSummary {
  ref: string;
  number: number;
  title: string;
  state: "open" | "closed";
  labels: string[];
  assignees: string[];
  author?: string;
  url: string;
  created_at: string;
}

/** What a pull request reads as, on every host. */
export interface PRSummary {
  ref: string;
  number: number;
  title: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  author: string;
  branch: string;
  base: string;
  head: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeState: string;
  /** SUCCESS | FAILURE | PENDING | ERROR | EXPECTED, or null with no checks. */
  checks: string | null;
  /** APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED, or null when no review is required. */
  reviewDecision: string | null;
  labels: string[];
  closingIssues: string[];
  fromFork: boolean;
  url: string;
  /** The host merges it by itself once checks and reviews allow (GitHub auto-merge, Azure DevOps auto-complete). */
  autoMerge: boolean;
  /** The merge commit, once merged; otherwise null. */
  mergeCommit: string | null;
}

/** The checks on one commit, on every host. */
export interface ChecksSummary {
  repo: string;
  ref: string;
  sha: string;
  /** SUCCESS | FAILURE | PENDING | ERROR, or null with no checks. */
  state: string | null;
  /** Every check finished. */
  done: boolean;
  checks: { name: string; status: string; conclusion: string | null; url: string | null }[];
  /** The failed ones' names and links, ready for a comment. */
  failed: { name: string; url: string | null }[];
}

/** The words a host uses in its tool descriptions. */
export interface HostWords {
  /** "GitHub", "Azure DevOps". */
  host: string;
  /** "issue", "work item". */
  issue: string;
  /** Labels as the host calls them: "labels", "tags". */
  labels: string;
  /** How a repo is written: "owner/name", "project/repo". */
  repo: string;
  /** Where issues live, from a repo: "a repo", "a repo's project". */
  where: string;
  /** How two issues can be linked: each relation and its label. */
  relations: Record<string, string>;
}

/** The relations every host has. */
export const RELATIONS = { blocked_by: "Blocked by", blocks: "Blocks", parent: "Parent", child: "Child", related: "Related" };

/** Every code host's tools, in the order the app lists them. */
export function codeHostTools(w: HostWords): ToolDef[] {
  const { host, issue, labels } = w;
  const linkInput = (z: Parameters<NonNullable<ToolDef["input"]>>[0]) => ({
    ref: z.string().min(3),
    relation: z.enum(Object.keys(w.relations) as [string, ...string[]]).describe(`What the other ${issue} (to) is to this one.`).meta({ title: "Relation", options: w.relations }),
    // One on its own is a list of one, and a `{field}` holding a list, put in a row of the list, is its items.
    to: z.preprocess((v) => (v === undefined || v === null ? v : [v].flat(2)), z.array(z.string().min(3))).describe(`The other ${issue}, or several. A {field} can hold one or a list.`),
  });
  return [
    { name: "repos", access: "read", description: `Lists the project's repos on this connection: ${w.repo}, short name, default branch and local checkout path. Empty when the project has no repos.` },
    { name: "repo_info", access: "read", description: `Reads a repo's settings on ${host}: default branch and whether it's private.`, input: (z) => z.object({ repo: z.string().optional() }) },
    { name: "list_labels", access: "read", description: `Lists the ${labels} ${issue}s can have in a repo: name, color and description.`, input: (z) => z.object({ repo: z.string().optional() }) },
    {
      name: "list_issue_types",
      access: "read",
      description: `Lists the types an ${issue} can have in a repo (Bug, Task, Feature…): name and description. Empty when the repo has none.`,
      input: (z) => z.object({ repo: z.string().optional() }),
    },
    { name: "account_repos", access: "read", description: `Lists the repos the signed-in account can reach on ${host}: ${w.repo}, private, default branch.` },
    { name: "viewer", access: "read", description: `The ${host} login the connector works as.` },
    { name: "co_author", access: "read", description: "Signed in as an app with a bot account: the bot as a commit co-author ({name, email}). Otherwise null." },
    { name: "get_issue", access: "read", description: `Reads an ${issue}: title, body, type, ${labels}, assignees, state.`, input: (z) => z.object({ ref: z.string().min(3) }) },
    {
      name: "list_issue_links",
      access: "read",
      description: `Lists an ${issue}'s links to others (blocked_by, parent, child…), each with the other's title and state. blocked is true while one that blocks it is open.`,
      input: (z) => z.object({ ref: z.string().min(3) }),
    },
    {
      name: "list_comments",
      access: "read",
      description: `Lists an ${issue}'s or PR's conversation comments, oldest first, as { comments, withheld }. With access, says whether each commenter can write to the repo. In a public repo, an AI step doesn't get comments by people who can't write to it (withheld counts them).`,
      input: (z) => z.object({ ref: z.string().min(3), access: z.boolean().optional() }),
    },
    {
      name: "list_issues",
      access: "read",
      description: `Lists ${issue}s in ${w.where}, optionally with a label.`,
      input: (z) => z.object({ repo: z.string().optional(), label: z.string().optional(), state: z.enum(["open", "closed", "all"]).default("open") }),
    },
    {
      name: "search_issues",
      access: "read",
      description: `Searches open ${issue}s in ${w.where} with the trigger search's qualifiers (e.g. 'label:bug crash').`,
      input: (z) => z.object({ repo: z.string().optional(), query: z.string().min(1).max(300) }),
    },
    {
      name: "get_pr",
      access: "read",
      description: "Reads a pull request: branch, base, mergeability (mergeState BEHIND: the base has moved on), checks, review decision, whether auto-merge is on, and its merge commit once merged.",
      input: (z) => z.object({ ref: z.string().min(3) }),
    },
    { name: "find_pr", access: "read", description: "Finds the open pull request from a branch of the repo.", input: (z) => z.object({ repo: z.string().optional(), branch: z.string().min(1) }) },
    { name: "list_prs", access: "read", description: "Lists open pull requests in a repo.", input: (z) => z.object({ repo: z.string().optional() }) },
    { name: "pr_reviews", access: "read", description: "Lists a pull request's reviews, oldest first, as { reviews, withheld }. In a public repo, an AI step doesn't get the text of reviews by people who can't write to it (withheld counts them).", input: (z) => z.object({ ref: z.string().min(3) }) },
    {
      name: "read_file",
      access: "read",
      description: "Reads a text file from a repo at a branch or commit (default: the default branch).",
      input: (z) => z.object({ repo: z.string().optional(), path: z.string().min(1), ref: z.string().optional() }),
    },
    {
      name: "comment",
      access: "write",
      description: `Posts a comment on an ${issue} or PR.`,
      input: (z) => z.object({ ref: z.string().min(3), body: z.string().min(1).max(60_000) }),
      creates: { ref: "{ref}#comment-{id}" },
      undo: { tool: "delete_comment", input: { ref: "{ref}", id: "{id}" }, summary: "Delete the comment on" },
    },
    { name: "add_labels", access: "write", description: `Adds ${labels} to an ${issue} or PR.`, input: (z) => z.object({ ref: z.string().min(3), labels: z.array(z.string().min(1)).min(1) }) },
    { name: "remove_label", access: "write", description: `Removes a label from an ${issue} or PR (no error when it isn't there).`, input: (z) => z.object({ ref: z.string().min(3), label: z.string().min(1) }) },
    {
      name: "set_issue_type",
      access: "write",
      description: `Sets an ${issue}'s type (Bug, Task, Feature…: one list_issue_types gives), or clears it with null where ${host} allows. Cancelling the item puts the old type back.`,
      input: (z) => z.object({ ref: z.string().min(3), type: z.string().min(1).nullable() }),
    },
    {
      name: "link_issues",
      access: "write",
      description: `Links an ${issue} to one or more others, all or none of them. relation is what the other (to) is to it: ${Object.keys(w.relations).join(", ")}. With blocked_by, to has to be done first; with blocks, it has to be done before to; with parent, to becomes its parent; with child, to becomes its child. An ${issue} has one parent: replace moves it from the one it has. Cancelling the item puts the links back as they were.`,
      input: (z) => z.object({ ...linkInput(z), replace: z.boolean().default(false).describe("For parent and child: move it when it already has another parent.") }),
    },
    {
      name: "unlink_issues",
      access: "write",
      description: `Removes links link_issues makes, to one or more ${issue}s (no error when one isn't there). Cancelling the item puts them back.`,
      input: (z) => z.object(linkInput(z)),
    },
    {
      name: "assign",
      access: "write",
      description: `Assigns people to an ${issue} or PR (default: the connector's own login).`,
      input: (z) => z.object({ ref: z.string().min(3), logins: z.array(z.string().min(1)).optional() }),
    },
    {
      name: "unassign",
      access: "write",
      description: `Removes people from an ${issue} or PR (default: the connector's own login).`,
      input: (z) => z.object({ ref: z.string().min(3), logins: z.array(z.string().min(1)).optional() }),
    },
    {
      name: "close_issue",
      access: "write",
      description: `Closes an ${issue} as completed or not planned.`,
      input: (z) => z.object({ ref: z.string().min(3), reason: z.enum(["completed", "not_planned"]).default("completed") }),
    },
    {
      name: "create_issue",
      access: "write",
      description: `Opens an ${issue}, optionally of a type (Bug, Task, Feature…).`,
      input: (z) => z.object({ repo: z.string().optional(), title: z.string().min(1).max(256), body: z.string().max(60_000), labels: z.array(z.string()).optional(), type: z.string().min(1).optional() }),
      creates: {},
      undo: { tool: "close_issue", input: { ref: "{ref}", reason: "not_planned" }, summary: `Close ${issue}` },
    },
    {
      name: "create_pr",
      access: "write",
      description: "Opens a pull request from a pushed branch (or returns the one already open from it).",
      input: (z) =>
        z.object({
          repo: z.string().optional(),
          head: z.string().min(1),
          base: z.string().optional(),
          title: z.string().min(1).max(256),
          body: z.string().max(60_000),
          draft: z.boolean().default(false),
        }),
      creates: {},
      undo: { tool: "close_pr", summary: "Close pull request" },
    },
    { name: "approve_pr", access: "write", description: "Approves a pull request with a review.", input: (z) => z.object({ ref: z.string().min(3), body: z.string().optional() }) },
    {
      name: "merge_pr",
      access: "write",
      description: `Merges a pull request when ${host} says it can (checks, reviews and policies as the repo requires) and it targets the default branch, then deletes its branch. With sha, only if the head is still that commit.`,
      input: (z) => z.object({ ref: z.string().min(3), sha: z.string().optional(), method: z.enum(["merge", "squash", "rebase"]).optional() }),
    },
    {
      name: "mark_pr_ready",
      access: "write",
      description: "Marks a draft pull request ready for review (no change when it isn't a draft).",
      input: (z) => z.object({ ref: z.string().min(3) }),
    },
    {
      name: "enable_auto_merge",
      access: "write",
      description: `Turns on ${host}'s auto-merge for a pull request, so ${host} merges it by itself once the checks and reviews the repo requires allow, with the connection's merge method. enabled is false when it can't: reason not_allowed (the repo doesn't allow auto-merge), clean (it can merge now: use merge_pr) or draft.`,
      input: (z) => z.object({ ref: z.string().min(3), method: z.enum(["merge", "squash", "rebase"]).optional() }),
    },
    { name: "disable_auto_merge", access: "write", description: `Turns ${host}'s auto-merge off for a pull request.`, input: (z) => z.object({ ref: z.string().min(3) }) },
    {
      name: "update_pr_branch",
      access: "write",
      description: `Brings a pull request's branch up to date with its base: ${host} merges the base in, with no worktree and no force push. updated is false and conflict true when they conflict (an agent or a person has to merge them).`,
      input: (z) => z.object({ ref: z.string().min(3) }),
    },
    {
      name: "get_checks",
      access: "read",
      description: "Reads the checks on a branch, tag or commit (default: the default branch): each check's state, whether all are done, the overall state and the failed ones with links.",
      input: (z) => z.object({ repo: z.string().optional(), ref: z.string().optional() }),
    },
    { name: "close_pr", access: "write", description: "Closes a pull request without merging, with an optional comment.", input: (z) => z.object({ ref: z.string().min(3), comment: z.string().max(60_000).optional() }) },
    { name: "reopen_issue", access: "write", description: `Reopens a closed ${issue}.`, input: (z) => z.object({ ref: z.string().min(3) }) },
    {
      name: "update_issue",
      access: "write",
      description: `Changes an ${issue}'s or PR's title or body (or both). Cancelling the item puts the old ones back.`,
      input: (z) =>
        z
          .object({ ref: z.string().min(3), title: z.string().min(1).max(256).optional(), body: z.string().max(60_000).optional() })
          .refine((o) => o.title !== undefined || o.body !== undefined, { message: "Give a title, a body, or both." }),
    },
    { name: "delete_comment", access: "write", description: `Deletes a comment (by id) on an ${issue} or PR.`, input: (z) => z.object({ ref: z.string().min(3), id: z.number().int() }) },
    { name: "delete_branch", access: "write", description: "Deletes a branch in a configured repo. Never the default branch.", input: (z) => z.object({ repo: z.string().optional(), branch: z.string().min(1) }) },
  ];
}

/** The names every code host's tools have (the contract a test checks both hosts against). */
export const CODE_HOST_TOOLS = codeHostTools({ host: "", issue: "", labels: "", repo: "", where: "", relations: RELATIONS }).map((t) => t.name);

/** The item `data` keys every code host's intake gives (hosts may add their own). */
export const CODE_HOST_ITEM_DATA = ["kind", "repo", "number", "labels", "assignees", "author", "state"] as const;

/**
 * Checks a write tool against the project's access levels, throwing what to change when it may not.
 * `repo` is the repo the tool acts in; `access` is unset outside a project boundary.
 */
export function checkAccess(tool: string, repo: string, access: Record<string, ProjectAccess> | undefined, project: string | undefined): void {
  const need = NEEDS[tool];
  if (!need) return;
  const inProject = project ? ` ${project}` : "";
  if (!access) throw new Error(`${tool} works only in a project's repos: add ${repo} to this pipeline's project, and let its steps ${LEVEL_LABEL[need]} there (Projects → Settings → Code).`);
  const have = access[repo.toLowerCase()] ?? "read";
  if (LEVELS.indexOf(have) < LEVELS.indexOf(need)) throw new Error(`The project${inProject} lets its steps ${LEVEL_LABEL[have]} in ${repo}, and ${tool} needs ${LEVEL_LABEL[need]}. Change it in Projects → Settings.`);
}

/** The pipeline-schema every code host shares: the project's repos and how far its steps may go in each. */
export const codeHostPipelineSchema = (z: any) =>
  z.object({
    repos: z
      .array(z.object({ repo: z.string(), access: z.enum(["read", "branch", "push", "pr", "merge"]), path: z.string().optional(), defaultBranch: z.string().optional() }))
      .default([]),
    project: z.string().optional(),
  });

/** One pipeline's settings for a code host: the connection's own, with the project's repos and access. */
export function codeHostForPipeline(config: any, use: { repos: { repo: string; access: ProjectAccess; path?: string; defaultBranch?: string }[]; project?: string }) {
  const repos = use.repos.map((r, i) => ({ repo: r.repo, default: i === 0, ...(r.path ? { path: r.path } : {}), ...(r.defaultBranch ? { defaultBranch: r.defaultBranch } : {}) }));
  return { ...config, repos, access: Object.fromEntries(use.repos.map((r) => [r.repo.toLowerCase(), r.access])), project: use.project };
}
