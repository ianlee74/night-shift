import type { ZodType } from "zod";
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

type Z = Parameters<NonNullable<ToolDef["input"]>>[0];

/** A repo as the input of a tool: optional, defaulting to the connection's own. */
export const repoArg = (z: Z, w: Pick<HostWords, "repo">) => z.string().optional().describe(`The repo, as ${w.repo}. Leave empty for the connection's default repo.`);
/** The issue or PR a tool acts on. `what` names it ("issue or PR", "pull request"). */
const refArg = (z: Z, w: HostWords, what = `${w.issue} or PR`) => z.string().min(3).describe(`The ${what}, e.g. ${w.repo.replace("name", "repo")}#123.`).meta({ title: "Ref" });
/** Text a tool posts, described the same way everywhere. */
const bodyText = (what: string, e: string) => `${what}, e.g. "${e}". Markdown works.`;
const branchText = (what: string) => `${what}, e.g. feature/login-fix.`;

/** The most issues one create_issues call opens. */
export const MAX_NEW_ISSUES = 20;

/** One issue for create_issues, as its input gives it. */
export interface NewIssue {
  title: string;
  body?: string;
  labels?: string[];
  type?: string;
}

/**
 * One entry of create_issues' list as a step's field may hold it. A `list` field holds text only, so
 * an AI that writes {title, body} parts there writes each as JSON text: that is read back as the
 * object. Any other text is an issue whose first line is its title and the rest its body, except text
 * that looks like JSON but isn't one object (cut short, say): that stays text and fails, rather than
 * opening an issue titled with broken JSON.
 */
export function newIssueFromText(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const text = v.trim();
  if (text.startsWith("{") || text.startsWith("[")) {
    try {
      const o: unknown = JSON.parse(text);
      return o && typeof o === "object" && !Array.isArray(o) ? o : v;
    } catch {
      return v;
    }
  }
  const [title = "", ...rest] = text.split("\n");
  return { title: title.trim(), body: rest.join("\n").trim() };
}

/** An issue entry that also takes text (see newIssueFromText). The meta keeps the object's shape for forms and the catalog. */
function newIssueEntry<T extends ZodType>(z: Z, issue: T) {
  const { $schema: _, ...shape } = z.toJSONSchema(issue, { io: "input" }) as Record<string, unknown>;
  return z.preprocess(newIssueFromText, issue).meta(shape);
}

/**
 * create_issues for any code host, from its own create_issue and close_issue: opens them in order, all
 * or none. When one fails, the ones already opened are closed again (not planned) and the error says
 * which one failed and what was closed.
 */
export async function createIssues(
  a: { repo?: string; issues: NewIssue[]; labels?: string[]; type?: string },
  one: (x: { repo?: string; title: string; body: string; labels?: string[]; type?: string }) => Promise<{ ref: string; url: string; title: string }>,
  close: (ref: string) => Promise<unknown>,
): Promise<{ issues: { ref: string; url: string; title: string }[]; refs: string[] }> {
  if (!Array.isArray(a.issues) || !a.issues.length) throw new Error("create_issues has no issues to open");
  if (a.issues.length > MAX_NEW_ISSUES) throw new Error(`create_issues opens at most ${MAX_NEW_ISSUES} at once, and was given ${a.issues.length}`);
  const made: { ref: string; url: string; title: string }[] = [];
  for (const [i, x] of a.issues.entries()) {
    const labels = [...new Set([...(a.labels ?? []), ...(x.labels ?? [])])];
    const type = x.type ?? a.type;
    try {
      made.push(await one({ ...(a.repo ? { repo: a.repo } : {}), title: x.title, body: x.body ?? "", ...(labels.length ? { labels } : {}), ...(type ? { type } : {}) }));
    } catch (e) {
      const closed: string[] = [];
      const left: string[] = [];
      for (const m of [...made].reverse()) await close(m.ref).then(() => closed.push(m.ref), () => left.push(m.ref));
      const undo = closed.length ? ` Closed again: ${closed.join(", ")}.` : "";
      const stuck = left.length ? ` Couldn't close (close them yourself): ${left.join(", ")}.` : "";
      throw new Error(`create_issues couldn't open number ${i + 1} ("${x.title}"): ${(e as Error).message}.${undo}${stuck}`);
    }
  }
  return { issues: made, refs: made.map((m) => m.ref) };
}

/** Every code host's tools, in the order the app lists them. */
export function codeHostTools(w: HostWords): ToolDef[] {
  const { host, issue, labels } = w;
  const repo = (z: Z) => repoArg(z, w);
  const ref = (z: Z, what?: string) => refArg(z, w, what);
  const pr = (z: Z) => ref(z, "pull request");
  const logins = (z: Z, verb: "assign" | "remove") =>
    z
      .array(z.string().min(1).describe("A login, e.g. octocat."))
      .optional()
      .describe(`The people to ${verb}, by login, e.g. octocat. \`{{me}}\` or \`@me\` is the connection's own login. Leave empty for the connection's own login.`);
  const mergeMethod = (z: Z) => z.enum(["merge", "squash", "rebase"]).optional().describe("How to merge: a merge commit, squash into one commit, or rebase. Leave empty for the connection's own setting.");
  const linkInput = (z: Z) => ({
    ref: ref(z),
    relation: z.enum(Object.keys(w.relations) as [string, ...string[]]).describe(`What the other ${issue} (to) is to this one.`).meta({ title: "Relation", options: w.relations }),
    // One on its own is a list of one, and a `{{field}}` holding a list, put in a row of the list, is its items.
    // The meta says what the form draws: the preprocess has no input shape of its own.
    to: z
      .preprocess((v) => (v === undefined || v === null ? v : [v].flat(2)), z.array(z.string().min(3)))
      .describe(`The other ${issue}, or several, e.g. ${w.repo.replace("name", "repo")}#456. A {{field}} can hold one or a list.`)
      .meta({ type: "array", items: { type: "string", description: `The other ${issue}, e.g. ${w.repo.replace("name", "repo")}#456.` } }),
  });
  return [
    { name: "repos", access: "read", description: `Lists the project's repos on this connection: ${w.repo}, short name, default branch and local checkout path. Empty when the project has no repos.`, input: (z) => z.object({}) },
    { name: "repo_info", access: "read", description: `Reads a repo's settings on ${host}: default branch and whether it's private.`, input: (z) => z.object({ repo: repo(z) }) },
    { name: "list_labels", access: "read", description: `Lists the ${labels} ${issue}s can have in a repo: name, color and description.`, input: (z) => z.object({ repo: repo(z) }) },
    {
      name: "list_issue_types",
      access: "read",
      description: `Lists the types an ${issue} can have in a repo (Bug, Task, Feature…): name and description. Empty when the repo has none.`,
      input: (z) => z.object({ repo: repo(z) }),
    },
    { name: "account_repos", access: "read", description: `Lists the repos the signed-in account can reach on ${host}: ${w.repo}, private, default branch.`, input: (z) => z.object({}) },
    { name: "viewer", access: "read", description: `The ${host} login the connector works as.`, input: (z) => z.object({}) },
    { name: "co_author", access: "read", description: "Signed in as an app with a bot account: the bot as a commit co-author ({name, email}). Otherwise null.", input: (z) => z.object({}) },
    { name: "get_issue", access: "read", description: `Reads an ${issue}: title, body, type, ${labels}, assignees, state.`, input: (z) => z.object({ ref: ref(z, issue) }) },
    {
      name: "list_issue_links",
      access: "read",
      description: `Lists an ${issue}'s links to others (blocked_by, parent, child…), each with the other's title and state. blocked is true while one that blocks it is open; children and openChildren count its sub-issues (children) and those not closed.`,
      input: (z) => z.object({ ref: ref(z, issue) }),
    },
    {
      name: "list_comments",
      access: "read",
      description: `Lists an ${issue}'s or PR's conversation comments, oldest first, as { comments, withheld }. With access, says whether each commenter can write to the repo. In a public repo, an AI step doesn't get comments by people who can't write to it (withheld counts them).`,
      input: (z) => z.object({ ref: ref(z), access: z.boolean().optional().describe("Also say whether each commenter can write to the repo. Off by default.") }),
    },
    {
      name: "list_issues",
      access: "read",
      description: `Lists ${issue}s in ${w.where}, optionally with a label.`,
      input: (z) =>
        z.object({
          repo: repo(z),
          label: z.string().optional().describe(`Only ${issue}s with this label, e.g. bug. Leave empty for all.`),
          state: z.enum(["open", "closed", "all"]).default("open").describe(`Which ${issue}s to list: open ones, closed ones or all. Open by default.`),
        }),
    },
    {
      name: "search_issues",
      access: "read",
      description: `Searches open ${issue}s in ${w.where} with the trigger search's qualifiers (e.g. 'label:bug crash').`,
      input: (z) => z.object({ repo: repo(z), query: z.string().min(1).max(300).describe("What to search for, with the trigger search's qualifiers, e.g. label:bug crash.") }),
    },
    {
      name: "get_pr",
      access: "read",
      description: "Reads a pull request: branch, base, mergeability (mergeState BEHIND: the base has moved on), checks, review decision, whether auto-merge is on, and its merge commit once merged.",
      input: (z) => z.object({ ref: pr(z) }),
    },
    { name: "find_pr", access: "read", description: "Finds the open pull request from a branch of the repo.", input: (z) => z.object({ repo: repo(z), branch: z.string().min(1).describe(branchText("The branch the pull request is from")) }) },
    { name: "list_prs", access: "read", description: "Lists open pull requests in a repo.", input: (z) => z.object({ repo: repo(z) }) },
    { name: "pr_reviews", access: "read", description: "Lists a pull request's reviews, oldest first, as { reviews, withheld }. In a public repo, an AI step doesn't get the text of reviews by people who can't write to it (withheld counts them).", input: (z) => z.object({ ref: pr(z) }) },
    {
      name: "read_file",
      access: "read",
      description: "Reads a text file from a repo at a branch or commit (default: the default branch).",
      input: (z) =>
        z.object({
          repo: repo(z),
          path: z.string().min(1).describe("The file's path in the repo, e.g. docs/README.md."),
          ref: z.string().optional().describe("The branch, tag or commit to read it at, e.g. main or v1.2.0. Leave empty for the default branch.").meta({ title: "Branch or commit" }),
        }),
    },
    {
      name: "comment",
      access: "write",
      description: `Posts a comment on an ${issue} or PR.`,
      input: (z) => z.object({ ref: ref(z), body: z.string().min(1).max(60_000).describe(bodyText("The comment", "Fixed in the latest commit")) }),
      creates: { ref: "{{ref}}#comment-{{id}}" },
      undo: { tool: "delete_comment", input: { ref: "{{ref}}", id: "{{id}}" }, summary: "Delete the comment on" },
    },
    {
      name: "add_labels",
      access: "write",
      repeatable: true,
      description: `Adds ${labels} to an ${issue} or PR.`,
      input: (z) => z.object({ ref: ref(z), labels: z.array(z.string().min(1).describe(`A label, e.g. bug.`)).min(1).describe(`The ${labels} to add, e.g. bug and needs-review.`) }),
    },
    { name: "remove_label", access: "write", repeatable: true, description: `Removes a label from an ${issue} or PR (no error when it isn't there).`, input: (z) => z.object({ ref: ref(z), label: z.string().min(1).describe("The label to remove, e.g. needs-review.") }) },
    {
      name: "create_label",
      access: "write",
      repeatable: true,
      description: `Makes a label in a repo, so ${issue}s can have it (no error when it is already there). ${host === "GitHub" ? "Never changes a label that exists." : `${host} makes a tag the first time it is used, so there is nothing to create.`}`,
      input: (z) =>
        z.object({
          repo: repo(z),
          name: z.string().min(1).max(50).describe("The label's name, e.g. ready-for-build."),
          color: z
            .string()
            .regex(/^[0-9a-fA-F]{6}$/, "six hex digits")
            .optional()
            .describe("The label's color as six hex digits, no #, e.g. 0e8a16. Leave empty for grey (ededed)."),
          description: z.string().max(100).optional().describe("What the label is for, up to 100 characters, e.g. Night Shift builds issues with this label."),
        }),
    },
    {
      name: "set_issue_type",
      access: "write",
      repeatable: true,
      description: `Sets an ${issue}'s type (Bug, Task, Feature…: one list_issue_types gives), or clears it with null where ${host} allows. Cancelling the item puts the old type back.`,
      input: (z) => z.object({ ref: ref(z, issue), type: z.string().min(1).nullable().describe(`The type, as list_issue_types gives it, e.g. Bug. Empty clears it where ${host} allows.`) }),
    },
    {
      name: "link_issues",
      access: "write",
      description: `Links an ${issue} to one or more others, all or none of them. relation is what the other (to) is to it: ${Object.keys(w.relations).join(", ")}. With blocked_by, to has to be done first; with blocks, it has to be done before to; with parent, to becomes its parent; with child, to becomes its child. An ${issue} has one parent: replace moves it from the one it has. Cancelling the item puts the links back as they were.`,
      input: (z) => z.object({ ...linkInput(z), replace: z.boolean().default(false).describe("For parent and child: move it when it already has another parent. Off: fail instead.") }),
    },
    {
      name: "unlink_issues",
      access: "write",
      repeatable: true,
      description: `Removes links link_issues makes, to one or more ${issue}s (no error when one isn't there). Cancelling the item puts them back.`,
      input: (z) => z.object(linkInput(z)),
    },
    {
      name: "assign",
      access: "write",
      repeatable: true,
      description: `Assigns people to an ${issue} or PR (default: the connector's own login). Cancelling the item takes off the people it added (on a one-assignee host, puts back the one before).`,
      input: (z) => z.object({ ref: ref(z), logins: logins(z, "assign") }),
    },
    {
      name: "unassign",
      access: "write",
      repeatable: true,
      description: `Removes people from an ${issue} or PR (default: the connector's own login).`,
      input: (z) => z.object({ ref: ref(z), logins: logins(z, "remove") }),
    },
    {
      name: "close_issue",
      access: "write",
      repeatable: true,
      description: `Closes an ${issue} as completed or not planned.`,
      input: (z) => z.object({ ref: ref(z, issue), reason: z.enum(["completed", "not_planned"]).default("completed").describe(`Why it's closed: completed, or not planned (won't be done). Completed by default.`) }),
    },
    {
      name: "create_issue",
      access: "write",
      description: `Opens an ${issue}, optionally of a type (Bug, Task, Feature…).`,
      input: (z) =>
        z.object({
          repo: repo(z),
          title: z.string().min(1).max(256).describe(`The ${issue}'s title, e.g. "Login fails on Safari".`),
          body: z.string().max(60_000).describe(bodyText(`The ${issue}'s description`, "Steps to reproduce: …")),
          labels: z.array(z.string().describe("A label, e.g. bug.")).optional().describe(`${labels[0]!.toUpperCase()}${labels.slice(1)} to put on it, e.g. bug.`),
          type: z.string().min(1).optional().describe(`The ${issue}'s type, as list_issue_types gives it, e.g. Bug. Leave empty for none.`),
        }),
      creates: {},
      undo: { tool: "close_issue", input: { ref: "{{ref}}", reason: "not_planned" }, summary: `Close ${issue}` },
    },
    {
      name: "create_issues",
      access: "write",
      description: `Opens several ${issue}s at once (up to ${MAX_NEW_ISSUES}), all or none: when one fails, those already opened are closed again as not planned. labels and type apply to every one, on top of each one's own. Gives issues (each with ref, url and title) and refs. Cancelling the item closes them, and cancels the project's open items that came from them.`,
      input: (z) =>
        z.object({
          repo: repo(z),
          issues: z
            .array(
              newIssueEntry(
                z,
                z.object({
                  title: z.string().min(1).max(256).describe(`The ${issue}'s title, e.g. "Login fails on Safari".`),
                  body: z.string().max(60_000).default("").describe(bodyText(`The ${issue}'s description`, "Steps to reproduce: …")),
                  labels: z.array(z.string()).optional().describe(`${labels[0]!.toUpperCase()}${labels.slice(1)} for this one only, e.g. bug.`),
                  type: z.string().min(1).optional().describe(`This one's type, e.g. Bug. Leave empty for the type below.`),
                }),
              ),
            )
            .min(1)
            .max(MAX_NEW_ISSUES)
            .describe(`The ${issue}s to open, each with title, body and optional ${labels} and type. A {{field}} holding such a list, e.g. {{issues}}, works.`),
          labels: z.array(z.string().describe("A label, e.g. bug.")).optional().describe(`${labels[0]!.toUpperCase()}${labels.slice(1)} to put on every one, e.g. stage:intent-ready.`),
          type: z.string().min(1).optional().describe(`The type of every one that doesn't give its own, as list_issue_types gives it, e.g. Bug. Leave empty for none.`),
        }),
      creates: { each: "issues" },
      undo: { tool: "close_issue", input: { ref: "{{ref}}", reason: "not_planned" }, summary: `Close ${issue}` },
    },
    {
      name: "create_pr",
      access: "write",
      repeatable: true,
      description: "Opens a pull request from a pushed branch (or returns the one already open from it).",
      input: (z) =>
        z.object({
          repo: repo(z),
          head: z.string().min(1).describe(branchText("The pushed branch to open it from")).meta({ title: "From branch" }),
          base: z.string().optional().describe("The branch to merge into, e.g. main. Leave empty for the default branch.").meta({ title: "Into branch" }),
          title: z.string().min(1).max(256).describe('The pull request\'s title, e.g. "Fix the login redirect".'),
          body: z.string().max(60_000).describe(bodyText("The pull request's description", "Fixes #123 by …")),
          draft: z.boolean().default(false).describe("Open it as a draft, not yet ready for review."),
        }),
      creates: { key: "{{repo}} {{head}}" },
      undo: { tool: "close_pr", summary: "Close pull request" },
    },
    { name: "approve_pr", access: "write", description: "Approves a pull request with a review. With sha, only if the head is still that commit.", input: (z) => z.object({ ref: pr(z), sha: z.string().optional().describe("Approve only if the pull request's head is still this commit, e.g. 4f9c2ab. Leave empty to approve whatever is there.").meta({ title: "Head commit" }), body: z.string().optional().describe(bodyText("A note with the approval", "Looks good")) }) },
    {
      name: "merge_pr",
      access: "write",
      description: `Merges a pull request when ${host} says it can (checks, reviews and policies as the repo requires) and it targets the default branch, then deletes its branch (never a fork's, or one with newer commits). With sha, only if the head is still that commit.`,
      input: (z) => z.object({ ref: pr(z), sha: z.string().optional().describe("Merge only if the pull request's head is still this commit, e.g. 4f9c2ab. Leave empty to merge whatever is there.").meta({ title: "Head commit" }), method: mergeMethod(z) }),
    },
    {
      name: "mark_pr_ready",
      access: "write",
      repeatable: true,
      description: "Marks a draft pull request ready for review (no change when it isn't a draft).",
      input: (z) => z.object({ ref: pr(z) }),
    },
    {
      name: "enable_auto_merge",
      access: "write",
      repeatable: true,
      description: `Turns on ${host}'s auto-merge for a pull request, so ${host} merges it by itself once the checks and reviews the repo requires allow, with the connection's merge method. enabled is false when it can't: reason not_allowed (the repo doesn't allow auto-merge), clean (it can merge now: use merge_pr) or draft.`,
      input: (z) => z.object({ ref: pr(z), method: mergeMethod(z) }),
    },
    { name: "disable_auto_merge", access: "write", repeatable: true, description: `Turns ${host}'s auto-merge off for a pull request.`, input: (z) => z.object({ ref: pr(z) }) },
    {
      name: "update_pr_branch",
      access: "write",
      repeatable: true,
      description: `Brings a pull request's branch up to date with its base: ${host} merges the base in, with no worktree and no force push. updated is false and conflict true when they conflict (an agent or a person has to merge them).`,
      input: (z) => z.object({ ref: pr(z) }),
    },
    {
      name: "get_checks",
      access: "read",
      description: "Reads the checks on a branch, tag or commit (default: the default branch): each check's state, whether all are done, the overall state and the failed ones with links.",
      input: (z) => z.object({ repo: repo(z), ref: z.string().optional().describe("The branch, tag or commit to read the checks of, e.g. main or 4f9c2ab. Leave empty for the default branch.").meta({ title: "Branch or commit" }) }),
    },
    { name: "close_pr", access: "write", description: "Closes a pull request without merging, with an optional comment.", input: (z) => z.object({ ref: pr(z), comment: z.string().max(60_000).optional().describe(bodyText("A comment to post as it closes", "Superseded by #124")) }) },
    { name: "reopen_issue", access: "write", repeatable: true, description: `Reopens a closed ${issue}.`, input: (z) => z.object({ ref: ref(z, issue) }) },
    {
      name: "update_issue",
      access: "write",
      repeatable: true,
      description: `Changes an ${issue}'s or PR's title or body (or both). Cancelling the item puts the old ones back.`,
      input: (z) =>
        z
          .object({
            ref: ref(z),
            title: z.string().min(1).max(256).optional().describe('The new title, e.g. "Login fails on Safari". Leave empty to keep it. Give a title, a body, or both.'),
            body: z.string().max(60_000).optional().describe(bodyText("The new description", "Steps to reproduce: …") + " Leave empty to keep it."),
          })
          .refine((o) => o.title !== undefined || o.body !== undefined, { message: "Give a title, a body, or both." }),
    },
    { name: "delete_comment", access: "write", description: `Deletes a comment (by id) on an ${issue} or PR.`, input: (z) => z.object({ ref: ref(z), id: z.number().int().describe("The comment's id, e.g. 1234567890 (comment gives it back as id).").meta({ title: "Comment id" }) }) },
    { name: "delete_branch", access: "write", description: "Deletes a branch in a configured repo. Never the default branch. With sha, only while the branch is at that commit: otherwise deleted is null, and head is where it is.", input: (z) => z.object({ repo: repo(z), branch: z.string().min(1).describe(branchText("The branch to delete")), sha: z.string().min(7).optional().describe("Delete it only while it is at this commit, e.g. 4f9c2ab, so commits pushed since aren't lost. Leave empty to delete it wherever it is.").meta({ title: "Head commit" }) }) },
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
