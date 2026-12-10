import { expandDates, parseSearch, splitList, type Search } from "../shared/github-search.js";

/**
 * An Azure DevOps trigger's search: the same search language as GitHub's triggers (so a pipeline
 * moves between them by changing the connection), turned into what Azure DevOps understands.
 * Work items are found with a WIQL query; pull requests are listed per repo and filtered here,
 * since WIQL doesn't reach them. A condition Azure DevOps has no equivalent for is an error that
 * names it, never silently dropped.
 *
 * - labels are tags; milestone-like planning is `iteration:` and `area:` (path and below);
 *   `wit:Bug,"User Story"` picks work item types.
 * - Without `wit:`, test and code-review work item types are left out.
 * - open and closed come from each type's states: Completed and Removed states are closed.
 */

export interface AdoSearchPlan {
  kind: "issue" | "pr" | "any";
  state: Search["state"];
  /** repo: qualifiers (project/repo), lower-cased as typed. */
  repos: string[];
  /** WIQL conditions for work items, ANDed, without the project and state (added per project). */
  wiql: string[];
  /** For work items: whether one matches what WIQL can't say (a work item with no tags). */
  wiMatches(w: { tags: string[] }): boolean;
  /** For pull requests: whether one matches (the PR as the connector reads it). */
  prMatches(pr: PrFacts, me: string): boolean;
}

/** What the PR filter looks at. */
export interface PrFacts {
  title: string;
  body: string;
  draft: boolean;
  author: string;
  branch: string;
  base: string;
  labels: string[];
  reviewers: { login: string; vote: number }[];
  reviewDecision: string | null;
  created_at: string;
  closed_at: string | null;
  state: "OPEN" | "CLOSED" | "MERGED";
}

export const HIDDEN_TYPES = ["Test Case", "Test Plan", "Test Suite", "Shared Steps", "Shared Parameter", "Code Review Request", "Code Review Response", "Feedback Request", "Feedback Response"];

/** A WIQL string literal. */
export const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const who = (v: string) => (v.toLowerCase() === "@me" ? "@Me" : lit(v));

/** Date conditions: >=2026-01-01, <2026-01-01, 2026-01-01..2026-02-01, or one day. */
function dateClauses(field: string, raw: string, now: Date): string[] {
  const v = expandDates(raw, now);
  const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(v);
  if (range) return [`${field} >= ${lit(range[1]!)}`, `${field} <= ${lit(range[2]!)}`];
  const m = /^(>=|<=|>|<)?(\d{4}-\d{2}-\d{2})$/.exec(v);
  if (!m) throw new Error(`"${raw}" isn't a date Azure DevOps triggers understand: use >=2026-01-01, <@today-7d or 2026-01-01..2026-02-01`);
  return [`${field} ${m[1] ?? "="} ${lit(m[2]!)}`];
}

function numberClauses(field: string, v: string): string[] {
  const range = /^(\d+)\.\.(\d+)$/.exec(v);
  if (range) return [`${field} >= ${range[1]}`, `${field} <= ${range[2]}`];
  const m = /^(>=|<=|>|<)?(\d+)$/.exec(v);
  if (!m) throw new Error(`"${v}" isn't a number: use 5, >5 or 2..10`);
  return [`${field} ${m[1] ?? "="} ${m[2]}`];
}

/** Whether a date (ISO) passes a date condition. */
function dateMatches(at: string | null, raw: string, now: Date): boolean {
  if (!at) return false;
  const day = at.slice(0, 10);
  const v = expandDates(raw, now);
  const range = /^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/.exec(v);
  if (range) return day >= range[1]! && day <= range[2]!;
  const m = /^(>=|<=|>|<)?(\d{4}-\d{2}-\d{2})$/.exec(v);
  if (!m) throw new Error(`"${raw}" isn't a date Azure DevOps triggers understand`);
  const d = m[2]!;
  return m[1] === ">=" ? day >= d : m[1] === "<=" ? day <= d : m[1] === ">" ? day > d : m[1] === "<" ? day < d : day === d;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Reads a trigger's search for Azure DevOps. Throws, naming it, on what Azure DevOps can't do. */
export function planSearch(q: string, now: Date = new Date()): AdoSearchPlan {
  const s = parseSearch(q);
  if (s.other.length) throw new Error(`Azure DevOps triggers don't understand ${s.other.map((o) => `"${o}"`).join(", ")}: use the conditions the search designer offers (AND, OR and brackets aren't supported; add a WIQL condition instead)`);
  const repos: string[] = [];
  for (const w of s.where) {
    if (w.type !== "repo") throw new Error(`Azure DevOps triggers look in repos (repo:project/repo), not ${w.type}:${w.value}`);
    repos.push(w.value.toLowerCase());
  }
  const wiql: string[] = [];
  const prTests: ((pr: PrFacts, me: string) => boolean)[] = [];
  const wiTests: ((w: { tags: string[] }) => boolean)[] = [];
  const issueOnly = (what: string) => {
    if (s.kind === "pr") throw new Error(`${what} is about work items: Azure DevOps pull requests don't have it`);
  };
  const prOnly = (what: string) => {
    if (s.kind === "issue") throw new Error(`${what} is about pull requests: add is:pr to the search`);
  };
  const user = (v: string, me: string) => (v.toLowerCase() === "@me" ? me : v);
  let typed = false;

  for (const c of s.conds) {
    const neg = !!c.neg;
    const v = c.value;
    switch (c.id) {
      case "label": {
        const tags = splitList(v);
        wiql.push(neg ? tags.map((t) => `[System.Tags] NOT CONTAINS ${lit(t)}`).join(" AND ") : `(${tags.map((t) => `[System.Tags] CONTAINS ${lit(t)}`).join(" OR ")})`);
        prTests.push((pr) => tags.some((t) => pr.labels.some((l) => same(l, t))) !== neg);
        break;
      }
      case "no-label":
        // WIQL compares tags only with CONTAINS: work items without tags are picked after the query.
        wiTests.push((w) => w.tags.length === 0);
        prTests.push((pr) => pr.labels.length === 0);
        break;
      case "author":
        wiql.push(`[System.CreatedBy] ${neg ? "<>" : "="} ${who(v)}`);
        prTests.push((pr, me) => same(pr.author, user(v, me)) !== neg);
        break;
      case "assignee":
        issueOnly("Assigned to");
        wiql.push(`[System.AssignedTo] ${neg ? "<>" : "="} ${who(v)}`);
        prTests.push(() => neg);
        break;
      case "no-assignee":
        issueOnly("Assigned to no one");
        wiql.push("[System.AssignedTo] = ''");
        prTests.push(() => true);
        break;
      case "wit": {
        issueOnly("Work item type");
        typed = !neg;
        const types = splitList(v);
        wiql.push(`[System.WorkItemType] ${neg ? "NOT IN" : "IN"} (${types.map(lit).join(", ")})`);
        break;
      }
      case "area":
        issueOnly("Area path");
        wiql.push(`[System.AreaPath] ${neg ? "NOT UNDER" : "UNDER"} ${lit(v)}`);
        break;
      case "iteration":
        issueOnly("Iteration");
        wiql.push(`[System.IterationPath] ${neg ? "NOT UNDER" : "UNDER"} ${lit(v)}`);
        break;
      case "created":
        wiql.push(...dateClauses("[System.CreatedDate]", v, now));
        prTests.push((pr) => dateMatches(pr.created_at, v, now));
        break;
      case "updated":
        issueOnly("Updated");
        wiql.push(...dateClauses("[System.ChangedDate]", v, now));
        break;
      case "closed":
        wiql.push(...dateClauses("[Microsoft.VSTS.Common.ClosedDate]", v, now));
        prTests.push((pr) => pr.state !== "OPEN" && dateMatches(pr.closed_at, v, now));
        break;
      case "merged":
        prOnly("Merged");
        prTests.push((pr) => pr.state === "MERGED" && dateMatches(pr.closed_at, v, now));
        break;
      case "comments":
        issueOnly("Number of comments");
        wiql.push(...numberClauses("[System.CommentCount]", v));
        break;
      case "draft":
        prOnly("Draft or ready");
        prTests.push((pr) => pr.draft === (v === "true"));
        break;
      case "review": {
        prOnly("Review status");
        const want = { approved: "APPROVED", changes_requested: "CHANGES_REQUESTED", required: "REVIEW_REQUIRED" }[v];
        prTests.push((pr) => (v === "none" ? pr.reviewers.every((r) => r.vote === 0) : pr.reviewDecision === want));
        break;
      }
      case "review-requested":
        prOnly("Review requested from");
        prTests.push((pr, me) => pr.reviewers.some((r) => same(r.login, user(v, me)) && r.vote === 0));
        break;
      case "reviewed-by":
        prOnly("Reviewed by");
        prTests.push((pr, me) => pr.reviewers.some((r) => same(r.login, user(v, me)) && r.vote !== 0) !== neg);
        break;
      case "head":
        prOnly("From branch");
        prTests.push((pr) => same(pr.branch, v) !== neg);
        break;
      case "base":
        prOnly("Into branch");
        prTests.push((pr) => same(pr.base, v) !== neg);
        break;
      case "in":
        break; // read with the words below
      default:
        throw new Error(`Azure DevOps triggers can't search by "${c.id}": take it out of the search, or use a WIQL condition`);
    }
  }

  const words = s.words.trim() ? (s.words.match(/"[^"]*"|\S+/g) ?? []).map((x) => x.replace(/^"|"$/g, "")) : [];
  if (words.length) {
    const inWhere = s.conds.find((c) => c.id === "in")?.value ?? "title,body";
    if (inWhere.includes("comments")) throw new Error("Azure DevOps triggers can't search comments: look in the title or the body");
    // Description is rich text (a long-text field): WIQL searches those with CONTAINS WORDS only.
    const fields = [inWhere.includes("title") ? "[System.Title] CONTAINS" : "", inWhere.includes("body") ? "[System.Description] CONTAINS WORDS" : ""].filter(Boolean);
    for (const w of words) wiql.push(`(${fields.map((f) => `${f} ${lit(w)}`).join(" OR ")})`);
    prTests.push((pr) => words.every((w) => (inWhere.includes("title") && pr.title.toLowerCase().includes(w.toLowerCase())) || (inWhere.includes("body") && pr.body.toLowerCase().includes(w.toLowerCase()))));
  }
  if (!typed) wiql.push(`[System.WorkItemType] NOT IN (${HIDDEN_TYPES.map(lit).join(", ")})`);
  if ((s.state === "merged" || s.state === "unmerged") && s.kind !== "pr") throw new Error("Only pull requests are merged: add is:pr to the search");

  return {
    kind: s.kind,
    state: s.state,
    repos,
    wiql,
    wiMatches: (w) => wiTests.every((t) => t(w)),
    prMatches: (pr, me) => prTests.every((t) => t(pr, me)),
  };
}

/** The whole WIQL query for one project's work items. `closedStates` are the project's Completed and Removed states. */
export function wiqlFor(plan: AdoSearchPlan, project: string, closedStates: string[], extra?: string): string {
  const where = [`[System.TeamProject] = ${lit(project)}`, ...plan.wiql];
  if (closedStates.length && (plan.state === "open" || plan.state === "closed")) where.push(`[System.State] ${plan.state === "open" ? "NOT IN" : "IN"} (${closedStates.map(lit).join(", ")})`);
  if (extra?.trim()) where.push(`(${extra.trim()})`);
  return `SELECT [System.Id] FROM WorkItems WHERE ${where.join(" AND ")} ORDER BY [System.CreatedDate] ASC`;
}

/** The pull request status to list for a search's state. */
export function prStatus(state: Search["state"]): "active" | "completed" | "abandoned" | "all" {
  return state === "open" ? "active" : state === "merged" ? "completed" : state === "unmerged" ? "abandoned" : "all";
}
