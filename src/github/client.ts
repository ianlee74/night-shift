import { createHash } from "node:crypto";
import { AppTokens } from "./app-auth.js";
import { callSignal, shared as forAll } from "../core/call-signal.js";
import { run } from "./exec.js";
import { priorityOf, type Priority } from "../shared/priority.js";
import { isAdvanced } from "../shared/github-search.js";

/**
 * GitHub client, ported from Night Shift 1: per-bucket concurrency,
 * rate-limit cooldowns, conditional GETs (ETag cache) and write spacing. The token lives only in
 * this object's closure: it is never written to disk, logged, or put in an error message.
 * Everything else depends on the `GitHub` interface only, so tests use an in-memory fake.
 */

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** False when trying again can't help (Night Shift then asks you at once instead of retrying). */
    readonly retry?: boolean,
  ) {
    super(message);
  }
}

/** GitHub's reason for a failed request: its `message`, plus the `errors` a 422 "Validation Failed" puts the real reason in. */
export function errorDetail(j: { message?: unknown; errors?: unknown }): string {
  const why = Array.isArray(j.errors)
    ? j.errors
        .map((e) => (typeof e === "string" ? e : e && typeof e === "object" ? ((e as { message?: string }).message ?? [(e as { field?: string }).field, (e as { code?: string }).code].filter(Boolean).join(" ")) : ""))
        .filter(Boolean)
    : [];
  const message = typeof j.message === "string" ? j.message : "";
  return [message, why.length ? `(${why.join("; ")})` : ""].filter(Boolean).join(" ").slice(0, 400);
}

/** GitHub's rate limits are split by API: search, GraphQL, and the rest of REST ("core"). */
export type RateBucket = "search" | "graphql" | "core";

/**
 * GitHub said to slow down (a 429, or a 403 for a primary or secondary rate limit). Calls on that
 * bucket fail fast with this error until `until`, instead of adding to the problem.
 */
export class RateLimitedError extends GitHubError {
  constructor(
    message: string,
    readonly bucket: RateBucket,
    readonly until: Date,
  ) {
    super(message, 429);
  }
}

export function bucketOf(path: string): RateBucket {
  if (path.startsWith("/search/")) return "search";
  if (path.startsWith("/graphql")) return "graphql";
  return "core";
}

export interface RepoInfo {
  full_name: string;
  default_branch: string;
  private: boolean;
  permissions?: { admin: boolean; push: boolean; pull: boolean };
}

interface RestRelease {
  id: number;
  tag_name: string;
  name: string | null;
  body: string | null;
  html_url: string;
  published_at: string | null;
  draft: boolean;
  prerelease: boolean;
  author?: { login: string };
  assets: { name: string; browser_download_url: string; size: number }[];
}

function toRelease(repo: string, r: RestRelease) {
  if (r.draft || !r.published_at) return null;
  return {
    repo, id: r.id, tag: r.tag_name, title: r.name || r.tag_name, body: r.body ?? "",
    url: r.html_url, published_at: r.published_at, prerelease: r.prerelease,
    author: r.author?.login ?? "ghost",
    assets: r.assets.map((a) => ({ name: a.name, url: a.browser_download_url, size: a.size })),
  };
}

export type Release = NonNullable<ReturnType<typeof toRelease>>;

export interface Issue {
  repo: string;
  number: number;
  title: string;
  state: "open" | "closed";
  created_at: string;
  closed_at: string | null;
  labels: string[];
  assignees: string[];
  url: string;
  body?: string;
  author?: string;
  /** The number is a pull request (the issues API lists both). */
  isPR?: boolean;
  /** The issue's type (Bug, Task, Feature…), or null with none. Only organizations' repos have types. */
  type?: string | null;
  /** GitHub's `author_association`: the author's relation to the repo (OWNER, MEMBER, COLLABORATOR, CONTRIBUTOR, FIRST_TIME_CONTRIBUTOR, FIRST_TIMER, NONE…). */
  association?: string;
  /** When it last changed (search results and the issues API give it). */
  updated_at?: string;
  /** GitHub's GraphQL id, for reading fields REST doesn't carry. */
  node_id?: string;
  /** The issue's priority (a lower rank is more urgent), or null with none. Read only when asked (`issuePriorities`). */
  priority?: Priority | null;
}

/** Who added a label, and when: one `labeled` event of an issue or PR. */
export interface LabelEvent {
  label: string;
  by: string;
  at: string;
}

/** When the issue's or PR's text (title or body) was last edited on GitHub, and by whom. */
export interface LastEdit {
  editedAt: string | null;
  editor: string | null;
}

/** One change of an issue's or PR's title or body: when, and by whom (null: an account that's gone). */
export interface Edit {
  at: string;
  by: string | null;
}

/** The links Night Shift makes between issues, from the one that is blocked, the sub-issue, or either of two related. */
export type IssueRelation = "parent" | "blocked_by" | "related";

/** An issue linked to another, and what it is to that one (`parent`: it's the parent). */
export interface LinkedIssue {
  relation: string;
  repo: string;
  number: number;
  title: string;
  state: "open" | "closed";
  url: string;
}

/** A search's issues, and whether they are every match. */
export type SearchResult = Issue[] & { complete: boolean };

export interface Comment {
  id: number;
  body: string;
  created_at: string;
  updated_at: string;
  user: string;
  /** Hidden in the thread (minimized as outdated, off-topic, resolved…). */
  minimized?: boolean;
  /** GitHub's `author_association` for the commenter. */
  association?: string;
}

export interface PullRequest {
  repo: string;
  number: number;
  title: string;
  body: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  isDraft: boolean;
  author: string;
  labels: string[];
  isCrossRepository: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  baseRefOid: string;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeStateStatus: string;
  /** SUCCESS | FAILURE | PENDING | ERROR | EXPECTED, or null with no checks. */
  checks: string | null;
  createdAt: string;
  mergedAt: string | null;
  mergeCommitSubject?: string | null;
  closingIssues: { repo: string; number: number }[];
  url: string;
  /** APPROVED | CHANGES_REQUESTED | REVIEW_REQUIRED, or null when no review is required. */
  reviewDecision?: string | null;
  /** GitHub's node id (GraphQL mutations need it). */
  id?: string;
  /** Auto-merge is on: GitHub merges it once its checks and reviews allow. */
  autoMerge?: boolean;
  /** The merge commit, once merged. */
  mergeCommitSha?: string | null;
}

/** The checks on one commit (GitHub's status check rollup: check runs and commit statuses). */
export interface CommitChecks {
  sha: string;
  /** SUCCESS | FAILURE | PENDING | ERROR | EXPECTED, or null with no checks. */
  state: string | null;
  checks: { name: string; status: string; conclusion: string | null; url: string | null }[];
}

export interface Review {
  id: number;
  user: string;
  /** GitHub's `author_association` for the reviewer. */
  association?: string;
  state: string;
  body: string;
  submitted_at: string | null;
}

export type Permission = "admin" | "maintain" | "write" | "triage" | "read" | "none";

export interface GitHub {
  listReleases(repo: string, includePrereleases: boolean): Promise<Release[]>;
  getRelease(repo: string, tag?: string): Promise<Release>;
  viewerLogin(): Promise<string>;
  /** The app's bot as a commit co-author (`name <id+name@users.noreply.github.com>`) when signed in as a GitHub App; otherwise null. */
  coAuthor(): Promise<{ name: string; email: string } | null>;
  repo(repo: string): Promise<RepoInfo>;
  /** File text on a branch, or null if it doesn't exist. */
  fileText(repo: string, path: string, ref: string): Promise<string | null>;

  listIssues(repo: string, opts: { label?: string; state?: "open" | "closed" | "all" }): Promise<Issue[]>;
  /**
   * Issues and pull requests (isPR) matching a search query, oldest first (at most 300). With repo,
   * the query is in that repo. `complete` is false when more matched than were returned (the 300
   * cap) or GitHub says the search timed out with partial results.
   */
  searchIssues(query: string, repo?: string): Promise<SearchResult>;
  /**
   * GitHub's Priority issue field for issues, by their GraphQL ids (100 to a query). An id maps to
   * null with no priority. Throws when GitHub can't give the field (no access, an older server).
   */
  issuePriorities(nodeIds: string[]): Promise<Map<string, Priority | null>>;
  /** A repo's labels. */
  listLabels(repo: string): Promise<{ name: string; color: string; description: string }[]>;
  /** The issue types a repo accepts (enabled ones). Empty when GitHub gives the repo none. */
  listIssueTypes(repo: string): Promise<{ name: string; description: string }[]>;
  /** Sets an issue's type by name, or clears it with null. */
  setIssueType(repo: string, n: number, type: string | null): Promise<Issue>;
  /** The issues an issue is linked to: blocked_by, blocks, parent, child, related, duplicate_of. With relation, only those. */
  issueLinks(repo: string, n: number, relation?: string): Promise<LinkedIssue[]>;
  /** Links an issue: `to` becomes its parent (replaceParent: instead of the one it has), blocks it, or is related to it. */
  linkIssues(relation: IssueRelation, from: { repo: string; number: number }, to: { repo: string; number: number }, replaceParent?: boolean): Promise<void>;
  unlinkIssues(relation: IssueRelation, from: { repo: string; number: number }, to: { repo: string; number: number }): Promise<void>;
  /** The repos the signed-in account can reach (a GitHub App: its installation's repos). */
  accountRepos(): Promise<{ repo: string; private: boolean; defaultBranch: string }[]>;
  getIssue(repo: string, n: number): Promise<Issue>;
  /** An issue's or PR's conversation comments, oldest first, each saying whether it is minimized (hidden). */
  listComments(repo: string, n: number): Promise<Comment[]>;
  /** Minimizes (hides) a comment as outdated; it stays in the thread. False when it no longer exists. */
  minimizeComment(repo: string, id: number): Promise<boolean>;
  postComment(repo: string, n: number, body: string): Promise<Comment>;
  addLabels(repo: string, n: number, labels: string[]): Promise<void>;
  /** Makes a label (default color ededed). `created: false` when it was already there. */
  createLabel(repo: string, label: { name: string; color?: string; description?: string }): Promise<{ created: boolean }>;
  removeLabel(repo: string, n: number, label: string): Promise<void>;
  addAssignees(repo: string, n: number, logins: string[]): Promise<void>;
  removeAssignees(repo: string, n: number, logins: string[]): Promise<void>;
  closeIssue(repo: string, n: number, reason: "completed" | "not_planned"): Promise<void>;
  reopenIssue(repo: string, n: number): Promise<void>;
  updateIssue(repo: string, n: number, o: { title?: string; body?: string }): Promise<Issue>;
  closePR(repo: string, n: number): Promise<void>;
  deleteComment(repo: string, id: number): Promise<void>;
  permission(repo: string, login: string): Promise<Permission>;
  /** Who added each label on an issue or PR, newest event per label (from its events). */
  labelEvents(repo: string, n: number): Promise<LabelEvent[]>;
  /** When an issue's or PR's title or body was last edited, and by whom (GraphQL `lastEditedAt` and `editor`, and the last `renamed` event). */
  lastEdit(repo: string, n: number): Promise<LastEdit>;
  /** Every change of the title or body after a time (ms). Throws when GitHub can't list them all. */
  editsSince(repo: string, n: number, since: number): Promise<Edit[]>;

  listOpenPRs(repo: string): Promise<PullRequest[]>;
  getPR(repo: string, n: number): Promise<PullRequest>;
  mergePR(
    repo: string,
    n: number,
    opts: { method: "merge" | "squash" | "rebase"; subject: string; sha: string },
  ): Promise<{ sha: string }>;
  deleteBranch(repo: string, branch: string): Promise<void>;
  /** The commit a branch is at, or null when there is no such branch. */
  branchHead(repo: string, branch: string): Promise<string | null>;
  /** Makes the branch from the default branch's head if it isn't there. */
  ensureBranch(repo: string, branch: string): Promise<void>;
  /** Creates a file on a branch (content is base64). */
  putFile(repo: string, path: string, branch: string, base64: string, message: string): Promise<void>;
  createIssue(repo: string, o: { title: string; body: string; labels?: string[]; type?: string }): Promise<Issue>;
  createPR(repo: string, o: { head: string; base: string; title: string; body: string; draft?: boolean }): Promise<{ number: number; url: string }>;
  /** The open PR from a branch of the same repo, or null. */
  findPR(repo: string, head: string): Promise<PullRequest | null>;
  /** Marks a draft PR ready for review. */
  markReady(repo: string, n: number): Promise<void>;
  /** Turns GitHub auto-merge on (with a merge method) or off. */
  setAutoMerge(repo: string, n: number, on: boolean, method?: "merge" | "squash" | "rebase"): Promise<void>;
  /** GitHub's "Update branch": merges the base into the PR's branch on GitHub. conflict: it can't, without a person or an agent. */
  updateBranch(repo: string, n: number, expectedHead?: string): Promise<{ updated: boolean; conflict: boolean }>;
  /** The checks on a branch, tag or commit. */
  commitChecks(repo: string, ref: string): Promise<CommitChecks>;
  /** Reviews on a PR, oldest first. */
  listReviews(repo: string, n: number): Promise<Review[]>;
  /** Reviews a PR; `sha` is the commit the review is of (default: its newest). */
  submitReview(repo: string, n: number, o: { event: "APPROVE" | "COMMENT"; body?: string; sha?: string }): Promise<void>;

  /** When GitHub's rate limit has REST or GraphQL calls paused, the time they resume. */
  blockedUntil?(): Date | null;
}

export interface GitHubOptions {
  apiBase?: string;
  /** For tests; otherwise `gh auth token`. */
  token?: string;
  /** A token that changes (a GitHub App's installation tokens); wins over `token`. */
  auth?: { token(): Promise<string>; invalidate?(): void; login?(): Promise<string> };
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Calls in flight at once per bucket. Search runs one at a time: GitHub limits it hardest. */
const CONCURRENCY: Record<RateBucket, number> = { search: 1, graphql: 2, core: 4 };
/** Pause after a rate-limit reply that names no reset time; doubles on each hit in a row. */
const DEFAULT_COOLDOWN_MS = 60_000;
const MAX_COOLDOWN_MS = 15 * 60_000;
/** Conditional-GET cache entries kept (bodies of unchanged reads; GitHub answers 304 for free). */
const ETAG_CACHE_MAX = 1000;
/** The longest one call may take. Without a limit, a call that hangs would hold its step (and one of the few slots) for good. */
export const CALL_TIMEOUT_MS = 60_000;
/** GitHub asks for at least a second between writes (POST, PATCH, PUT, DELETE). */
const WRITE_GAP_MS = 1000;

/** A counting semaphore: at most `n` holders at once, the rest wait in order. */
class Slots {
  private active = 0;
  private waiting: (() => void)[] = [];
  constructor(private readonly n: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.n) await new Promise<void>((r) => this.waiting.push(r));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }
}

export async function ghToken(): Promise<string> {
  const r = await run("gh", ["auth", "token"], { timeoutMs: 15_000 });
  const token = r.stdout.trim();
  if (r.code !== 0 || !token) {
    throw new GitHubError("gh is not signed in. Run `gh auth login`.", 401);
  }
  return token;
}

const PR_FIELDS = `
  id number title body state isDraft isCrossRepository baseRefName headRefName headRefOid baseRefOid
  mergeable mergeStateStatus createdAt mergedAt url reviewDecision
  autoMergeRequest { enabledAt }
  mergeCommit { oid message }
  author { login }
  labels(first: 50) { nodes { name } }
  closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
`;

interface GqlPR {
  id?: string;
  number: number;
  title: string;
  body: string;
  state: PullRequest["state"];
  isDraft: boolean;
  isCrossRepository: boolean;
  baseRefName: string;
  headRefName: string;
  headRefOid: string;
  baseRefOid: string;
  mergeable: PullRequest["mergeable"];
  mergeStateStatus: string;
  createdAt: string;
  mergedAt: string | null;
  url: string;
  reviewDecision?: string | null;
  mergeCommit: { oid?: string; message: string } | null;
  autoMergeRequest?: { enabledAt: string | null } | null;
  author: { login: string } | null;
  labels: { nodes: { name: string }[] };
  closingIssuesReferences: { nodes: { number: number; repository: { nameWithOwner: string } }[] };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
}

function toPR(repo: string, p: GqlPR): PullRequest {
  return {
    repo,
    number: p.number,
    title: p.title,
    body: p.body ?? "",
    state: p.state,
    isDraft: p.isDraft,
    author: p.author?.login ?? "ghost",
    labels: p.labels.nodes.map((l) => l.name),
    isCrossRepository: p.isCrossRepository,
    baseRefName: p.baseRefName,
    headRefName: p.headRefName,
    headRefOid: p.headRefOid,
    baseRefOid: p.baseRefOid,
    mergeable: p.mergeable,
    mergeStateStatus: p.mergeStateStatus,
    checks: p.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null,
    createdAt: p.createdAt,
    mergedAt: p.mergedAt,
    // The full first line: messageHeadline truncates long subjects, which would drop a trailing [skip ci].
    mergeCommitSubject: p.mergeCommit ? (p.mergeCommit.message.split("\n")[0] ?? "") : null,
    closingIssues: p.closingIssuesReferences.nodes.map((n) => ({
      repo: n.repository.nameWithOwner,
      number: n.number,
    })),
    url: p.url,
    reviewDecision: p.reviewDecision ?? null,
    ...(p.id ? { id: p.id } : {}),
    autoMerge: !!p.autoMergeRequest,
    mergeCommitSha: p.mergeCommit?.oid ?? null,
  };
}

interface RestIssue {
  id?: number;
  node_id?: string;
  number: number;
  title: string;
  state: "open" | "closed";
  created_at: string;
  closed_at: string | null;
  labels: ({ name: string } | string)[];
  assignees: { login: string }[] | null;
  html_url: string;
  body?: string | null;
  user?: { login: string } | null;
  pull_request?: unknown;
  /** Search results: https://api.github.com/repos/owner/name */
  repository_url?: string;
  type?: { name: string } | null;
  author_association?: string;
  updated_at?: string;
}

function repoFromUrl(u: string | undefined): string | null {
  const m = u?.match(/\/repos\/([^/]+\/[^/]+)$/);
  return m ? m[1]! : null;
}

function toIssue(repo: string, i: RestIssue): Issue {
  return {
    repo,
    number: i.number,
    title: i.title,
    state: i.state,
    created_at: i.created_at,
    closed_at: i.closed_at,
    labels: i.labels.map((l) => (typeof l === "string" ? l : l.name)),
    assignees: (i.assignees ?? []).map((a) => a.login),
    url: i.html_url,
    body: i.body ?? "",
    author: i.user?.login ?? "ghost",
    ...(i.pull_request ? { isPR: true } : {}),
    type: i.type?.name ?? null,
    ...(i.author_association ? { association: i.author_association } : {}),
    ...(i.updated_at ? { updated_at: i.updated_at } : {}),
    ...(i.node_id ? { node_id: i.node_id } : {}),
  };
}

function split(repo: string): [string, string] {
  const [o, n] = repo.split("/");
  return [o!, n!];
}

export async function createGitHub(opts: GitHubOptions = {}): Promise<GitHub> {
  const apiBase = opts.apiBase ?? "https://api.github.com";
  const fixed = opts.auth ? null : (opts.token ?? (await ghToken()));
  const tokenOf = async () => fixed ?? (await opts.auth!.token());
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const slots: Record<RateBucket, Slots> = {
    search: new Slots(CONCURRENCY.search),
    graphql: new Slots(CONCURRENCY.graphql),
    core: new Slots(CONCURRENCY.core),
  };
  const blocked = new Map<RateBucket, number>();
  const strikes = new Map<RateBucket, number>();
  const etags = new Map<string, { etag: string; body: string; type: string }>();
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let writeChain: Promise<void> = Promise.resolve();
  let lastWrite = -Infinity;
  /** Spaces writes WRITE_GAP_MS apart, in call order. */
  function writeTurn(): Promise<void> {
    const turn = writeChain.then(async () => {
      const wait = lastWrite + WRITE_GAP_MS - now();
      if (wait > 0) await sleep(wait);
      lastWrite = now();
    });
    writeChain = turn.catch(() => {});
    return turn;
  }

  function checkBlocked(bucket: RateBucket) {
    const until = blocked.get(bucket);
    if (until === undefined) return;
    if (now() >= until) {
      blocked.delete(bucket);
      return;
    }
    const at = new Date(until);
    throw new RateLimitedError(`GitHub rate limit: ${bucket} calls paused until ${at.toLocaleTimeString()}`, bucket, at);
  }

  /** A 429, or a 403 that is a rate limit (not a permission problem): pause the bucket. */
  async function checkRateLimit(res: Response, bucket: RateBucket): Promise<void> {
    if (res.status !== 429 && res.status !== 403) return;
    const retryAfter = Number(res.headers.get("retry-after"));
    const remaining = res.headers.get("x-ratelimit-remaining");
    let message = "";
    try {
      message = ((await res.clone().json()) as { message?: string }).message ?? "";
    } catch {}
    const limited = res.status === 429 || retryAfter > 0 || remaining === "0" || /rate limit/i.test(message);
    if (limited) pause(res, bucket, message);
  }

  /** Pauses the bucket for as long as GitHub's headers say, and throws. */
  function pause(res: Response, bucket: RateBucket, message: string): never {
    const retryAfter = Number(res.headers.get("retry-after"));
    const remaining = res.headers.get("x-ratelimit-remaining");
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    const strike = (strikes.get(bucket) ?? 0) + 1;
    strikes.set(bucket, strike);
    let until = now() + Math.min(DEFAULT_COOLDOWN_MS * 2 ** (strike - 1), MAX_COOLDOWN_MS);
    if (retryAfter > 0) until = now() + retryAfter * 1000;
    else if (remaining === "0" && reset > 0) until = Math.max(reset * 1000, now() + 1000);
    blocked.set(bucket, Math.max(blocked.get(bucket) ?? 0, until));
    const at = new Date(until);
    throw new RateLimitedError(
      `GitHub rate limit: ${bucket} calls paused until ${at.toLocaleTimeString()} (${message.slice(0, 120) || `HTTP ${res.status}`})`,
      bucket,
      at,
    );
  }

  async function request(
    method: string,
    path: string,
    init: { accept?: string; body?: unknown } = {},
  ): Promise<Response> {
    const bucket = bucketOf(path);
    checkBlocked(bucket);
    if (method !== "GET" && bucket === "core") await writeTurn();
    return slots[bucket].run(async () => {
      checkBlocked(bucket);
      const accept = init.accept ?? "application/vnd.github+json";
      const headers: Record<string, string> = {
        authorization: `Bearer ${await forAll(tokenOf)}`,
        accept,
        "x-github-api-version": "2022-11-28",
        "user-agent": "night-shift",
      };
      if (init.body !== undefined) headers["content-type"] = "application/json";
      // Conditional GETs: an unchanged resource comes back 304, which GitHub doesn't count
      // against the rate limit, and we answer from the copy we kept.
      const key = method === "GET" ? `${accept} ${path}` : null;
      const cached = key ? etags.get(key) : undefined;
      if (cached) headers["if-none-match"] = cached.etag;
      const send = () =>
        doFetch(`${apiBase}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: callSignal(CALL_TIMEOUT_MS) }).catch((e) => {
          // 504: no answer came, so a write may have happened (step-errors.ts reads the status).
          if ((e as Error)?.name === "TimeoutError") throw new GitHubError(`GitHub didn't answer ${method} ${path.split("?")[0]} within ${CALL_TIMEOUT_MS / 1000} seconds`, 504);
          throw e;
        });
      let res = await send();
      // An app's installation token can be revoked or run out early: get a new one and try once more.
      if (res.status === 401 && opts.auth?.invalidate) {
        opts.auth.invalidate();
        headers.authorization = `Bearer ${await forAll(tokenOf)}`;
        res = await send();
      }
      if (res.status === 304 && cached && key) {
        strikes.delete(bucket);
        etags.delete(key);
        etags.set(key, cached);
        return new Response(cached.body, { status: 200, headers: { "content-type": cached.type } });
      }
      await checkRateLimit(res, bucket);
      if (res.ok) strikes.delete(bucket);
      const etag = res.headers.get("etag");
      if (key && res.status === 200 && etag) {
        const body = await res.clone().text();
        etags.delete(key);
        etags.set(key, { etag, body, type: res.headers.get("content-type") ?? "application/json" });
        if (etags.size > ETAG_CACHE_MAX) etags.delete(etags.keys().next().value!);
      }
      return res;
    });
  }

  async function json<T>(method: string, path: string, body?: unknown): Promise<T> {
    return parsed<T>(await request(method, path, { body }), method, path);
  }

  async function parsed<T>(res: Response, method: string, path: string): Promise<T> {
    if (!res.ok) {
      let detail = "";
      try {
        const why = errorDetail((await res.json()) as { message?: unknown; errors?: unknown });
        if (why) detail = `: ${why}`;
      } catch {}
      throw new GitHubError(`GitHub ${res.status} for ${method} ${path.split("?")[0]}${detail}`, res.status);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    return (text ? JSON.parse(text) : undefined) as T;
  }

  async function paged<T>(path: string, max = 20): Promise<T[]> {
    const out: T[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 1; page <= max; page++) {
      const batch = await json<T[]>("GET", `${path}${sep}per_page=100&page=${page}`);
      out.push(...batch);
      if (batch.length < 100) break;
    }
    return out;
  }

  async function gql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    const res = await request("POST", "/graphql", { body: { query, variables } });
    const r = await parsed<{ data?: T; errors?: { type?: string; message: string }[] }>(res, "POST", "/graphql");
    // Over a rate limit, GraphQL answers 200 with an error in the body: wait it out like any other.
    const over = r.errors?.find((e) => e.type === "RATE_LIMITED" || /rate limit/i.test(e.message ?? "")) ?? (r.errors?.length && res.headers.get("x-ratelimit-remaining") === "0" && !r.data ? r.errors[0] : undefined);
    if (over) pause(res, "graphql", over.message ?? "");
    if (r.errors?.length) throw new GitHubError(`GitHub GraphQL: ${r.errors[0]!.message.slice(0, 200)}`, 400);
    return r.data as T;
  }

  const restIssue = (i: { repo: string; number: number }) => json<RestIssue>("GET", `/repos/${i.repo}/issues/${i.number}`);
  /** Says plainly when the server (an older GitHub Enterprise) has no related issues. */
  async function relatedGql<T>(query: string, variables: Record<string, unknown>): Promise<T> {
    return gql<T>(query, variables).catch((e) => {
      if (noSuchField(e)) throw new GitHubError("This GitHub server has no related issues", 400);
      throw e;
    });
  }
  const noSuchField = (e: unknown) => e instanceof GitHubError && (e.status === 404 || /doesn't exist on type|isn't a defined input type/.test(e.message));

  const gh: GitHub = {
    blockedUntil() {
      let latest = 0;
      for (const b of ["core", "graphql"] as const) {
        const u = blocked.get(b);
        if (u !== undefined && u > now() && u > latest) latest = u;
      }
      return latest ? new Date(latest) : null;
    },
    async listReleases(repo, includePrereleases) {
      const rows = await paged<RestRelease>(`/repos/${repo}/releases`);
      return rows.map((r) => toRelease(repo, r))
        .filter((r): r is Release => !!r && (includePrereleases || !r.prerelease))
        .sort((a, b) => b.published_at.localeCompare(a.published_at));
    },
    async getRelease(repo, tag) {
      const suffix = tag ? "tags/" + encodeURIComponent(tag) : "latest";
      const release = toRelease(repo, await json<RestRelease>("GET", `/repos/${repo}/releases/${suffix}`));
      if (!release) throw new Error("This release has not been published.");
      return release;
    },
    async viewerLogin() {
      if (opts.auth?.login) return opts.auth.login();
      return (await json<{ login: string }>("GET", "/user")).login;
    },
    async coAuthor() {
      if (!opts.auth?.login) return null;
      const login = await opts.auth.login();
      const u = await json<{ id: number }>("GET", `/users/${encodeURIComponent(login)}`);
      return { name: login, email: `${u.id}+${login}@users.noreply.github.com` };
    },
    async repo(repo) {
      return json<RepoInfo>("GET", `/repos/${repo}`);
    },
    async fileText(repo, path, ref) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const res = await request("GET", `/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(ref)}`, {
        accept: "application/vnd.github.raw+json",
      });
      if (res.status === 404) return null;
      if (!res.ok) throw new GitHubError(`GitHub ${res.status} reading ${path}`, res.status);
      return res.text();
    },

    async listIssues(repo, opts) {
      const q = new URLSearchParams({ state: opts.state ?? "open", sort: "created", direction: "asc" });
      if (opts.label) q.set("labels", opts.label);
      const all = await paged<RestIssue>(`/repos/${repo}/issues?${q}`, 10);
      return all.filter((i) => !i.pull_request).map((i) => toIssue(repo, i));
    },
    async searchIssues(query, repo) {
      const out: Issue[] = [];
      let total = 0;
      let partial = false;
      // GitHub reads AND, OR, NOT and brackets only in its advanced search.
      const advanced = isAdvanced(query) ? "&advanced_search=true" : "";
      for (let page = 1; page <= 3; page++) {
        const r = await json<{ items: RestIssue[]; total_count?: number; incomplete_results?: boolean }>(
          "GET",
          `/search/issues?per_page=100&page=${page}&sort=created&order=asc${advanced}&q=${encodeURIComponent(query)}`,
        );
        out.push(...r.items.map((i) => toIssue(repo ?? repoFromUrl(i.repository_url) ?? "", i)));
        total = Math.max(total, r.total_count ?? 0);
        if (r.incomplete_results) partial = true;
        if (r.items.length < 100) break;
      }
      return Object.assign(out, { complete: !partial && out.length >= total && out.length < 300 });
    },
    async issuePriorities(nodeIds) {
      const out = new Map<string, Priority | null>();
      type Val = { name?: string; field?: { name?: string; options?: { name: string }[] } } | null;
      for (let n = 0; n < nodeIds.length; n += 100) {
        const ids = nodeIds.slice(n, n + 100);
        // The shape of GitHub's issue fields in GraphQL is not verified; an error here makes the caller fall back to labels.
        const r = await gql<{ nodes: ({ id?: string; issueFieldValues?: { nodes: Val[] } } | null)[] }>(
          `query($ids:[ID!]!){nodes(ids:$ids){... on Issue{id issueFieldValues(first:20){nodes{... on IssueFieldSingleSelectValue{name field{... on IssueFieldSingleSelect{name options{name}}}}}}}}}`,
          { ids },
        );
        for (const node of r.nodes ?? []) {
          if (!node?.id) continue;
          const v = node.issueFieldValues?.nodes?.find((x) => x?.name && x.field?.name?.toLowerCase() === "priority");
          if (!v?.name) {
            out.set(node.id, null);
            continue;
          }
          const at = v.field?.options?.findIndex((o) => o.name === v.name) ?? -1;
          out.set(node.id, priorityOf(v.name, at >= 0 ? at : undefined));
        }
      }
      return out;
    },
    async listLabels(repo) {
      return (await paged<{ name: string; color: string; description: string | null }>(`/repos/${repo}/labels`, 5)).map((l) => ({ name: l.name, color: l.color, description: l.description ?? "" }));
    },
    async listIssueTypes(repo) {
      // Per repo, so it works for a user's repos as well as an organization's.
      const res = await request("GET", `/repos/${repo}/issue-types`);
      if (res.status === 404) return [];
      if (!res.ok) throw new GitHubError(`GitHub ${res.status} listing ${repo}'s issue types`, res.status);
      const all = (await res.json()) as { name: string; description: string | null; is_enabled?: boolean }[];
      return all.filter((t) => t.is_enabled !== false).map((t) => ({ name: t.name, description: t.description ?? "" }));
    },
    async setIssueType(repo, n, type) {
      try {
        return toIssue(repo, await json<RestIssue>("PATCH", `/repos/${repo}/issues/${n}`, { type }));
      } catch (e) {
        if (e instanceof GitHubError && e.status === 422 && type !== null) {
          const names = await gh.listIssueTypes(repo).then((ts) => ts.map((t) => t.name), () => null);
          const known = names === null ? "list_issue_types lists the ones it accepts" : names.length ? `it accepts ${names.join(", ")}` : "it has no issue types, so use labels";
          throw new GitHubError(`${e.message}. ${repo} has no "${type}" issue type: ${known}`, 422);
        }
        throw e;
      }
    },
    async issueLinks(repo, n, relation) {
      const at = `/repos/${repo}/issues/${n}`;
      const wants = (r: string) => !relation || relation === r;
      const linked = (r: string, is: RestIssue[]): LinkedIssue[] => is.map((i) => ({ relation: r, repo: repoFromUrl(i.repository_url) ?? repo, number: i.number, title: i.title, state: i.state, url: i.html_url }));
      // A 404: an older GitHub Enterprise server without that kind of link (the caller has read the issue).
      const list = async (r: string, path: string) =>
        wants(r)
          ? linked(
              r,
              await paged<RestIssue>(`${at}${path}`).catch((e) => {
                if (e instanceof GitHubError && e.status === 404) return [];
                throw e;
              }),
            )
          : [];
      const parent = async () => {
        if (!wants("parent")) return [];
        const p = await json<RestIssue>("GET", `${at}/parent`).catch((e) => {
          if (e instanceof GitHubError && e.status === 404) return null;
          throw e;
        });
        return p ? linked("parent", [p]) : [];
      };
      type N = { number: number; title: string; state: string; url: string; repository: { nameWithOwner: string } };
      const others = async (): Promise<LinkedIssue[]> => {
        if (!wants("related") && !wants("duplicate_of")) return [];
        const [owner, name] = split(repo);
        const fields = "number title state url repository { nameWithOwner }";
        const r = await gql<{ repository: { issue: { duplicateOf: N | null; relatesTo: { nodes: N[] } } | null } | null }>(
          `query($owner: String!, $name: String!, $n: Int!) { repository(owner: $owner, name: $name) { issue(number: $n) { duplicateOf { ${fields} } relatesTo(first: 100) { nodes { ${fields} } } } } }`,
          { owner, name, n },
        ).catch((e) => {
          // An older GitHub Enterprise server has neither.
          if (noSuchField(e)) return null;
          throw e;
        });
        const i = r?.repository?.issue;
        const of = (rel: string, ns: N[]) => (wants(rel) ? ns.map((x) => ({ relation: rel, repo: x.repository.nameWithOwner, number: x.number, title: x.title, state: x.state === "OPEN" ? ("open" as const) : ("closed" as const), url: x.url })) : []);
        return i ? [...of("related", i.relatesTo.nodes), ...of("duplicate_of", i.duplicateOf ? [i.duplicateOf] : [])] : [];
      };
      return (await Promise.all([list("blocked_by", "/dependencies/blocked_by"), list("blocks", "/dependencies/blocking"), parent(), list("child", "/sub_issues"), others()])).flat();
    },
    async linkIssues(relation, from, to, replaceParent) {
      if (relation === "related") {
        const [a, b] = await Promise.all([restIssue(from), restIssue(to)]);
        await relatedGql("mutation($a: ID!, $b: ID!) { addRelatesTo(input: { issueId: $a, relatedIssueId: $b }) { clientMutationId } }", { a: a.node_id, b: b.node_id });
      } else if (relation === "parent") {
        await json("POST", `/repos/${to.repo}/issues/${to.number}/sub_issues`, { sub_issue_id: (await restIssue(from)).id, ...(replaceParent ? { replace_parent: true } : {}) });
      } else await json("POST", `/repos/${from.repo}/issues/${from.number}/dependencies/blocked_by`, { issue_id: (await restIssue(to)).id });
    },
    async unlinkIssues(relation, from, to) {
      if (relation === "related") {
        const [a, b] = await Promise.all([restIssue(from), restIssue(to)]);
        await relatedGql("mutation($a: ID!, $b: ID!) { removeRelatesTo(input: { issueId: $a, relatedIssueId: $b }) { clientMutationId } }", { a: a.node_id, b: b.node_id });
      } else if (relation === "parent") {
        await json("DELETE", `/repos/${to.repo}/issues/${to.number}/sub_issue`, { sub_issue_id: (await restIssue(from)).id });
      } else await json("DELETE", `/repos/${from.repo}/issues/${from.number}/dependencies/blocked_by/${(await restIssue(to)).id}`);
    },
    async accountRepos() {
      type R = { full_name: string; private: boolean; default_branch: string };
      const all: R[] = [];
      if (opts.auth?.login) {
        // A GitHub App reaches its installation's repos.
        for (let page = 1; page <= 10; page++) {
          const r = await json<{ repositories: R[] }>("GET", `/installation/repositories?per_page=100&page=${page}`);
          all.push(...r.repositories);
          if (r.repositories.length < 100) break;
        }
      } else all.push(...(await paged<R>("/user/repos?sort=full_name&affiliation=owner,collaborator,organization_member", 10)));
      return all.map((r) => ({ repo: r.full_name, private: r.private, defaultBranch: r.default_branch })).sort((a, b) => a.repo.localeCompare(b.repo));
    },
    async getIssue(repo, n) {
      return toIssue(repo, await json<RestIssue>("GET", `/repos/${repo}/issues/${n}`));
    },
    async listComments(repo, n) {
      const all = await paged<{ id: number; body: string; created_at: string; updated_at: string; user: { login: string } | null; author_association?: string }>(
        `/repos/${repo}/issues/${n}/comments`,
      );
      if (!all.length) return [];
      // REST doesn't say which comments are hidden; GraphQL does.
      const [owner, name] = repo.split("/");
      const hidden = new Set<number>();
      let after: string | null = null;
      for (let page = 0; page < 10; page++) {
        type Conn = { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: { databaseId: number | null; isMinimized: boolean }[] };
        const d: { repository: { issueOrPullRequest: { comments: Conn } | null } | null } = await gql(
          `query($owner: String!, $name: String!, $n: Int!, $after: String) {
            repository(owner: $owner, name: $name) {
              issueOrPullRequest(number: $n) {
                ... on Issue { comments(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { databaseId isMinimized } } }
                ... on PullRequest { comments(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes { databaseId isMinimized } } }
              }
            }
          }`,
          { owner, name, n, after },
        );
        const c = d.repository?.issueOrPullRequest?.comments;
        if (!c) break;
        for (const x of c.nodes) if (x.isMinimized && x.databaseId !== null) hidden.add(x.databaseId);
        if (!c.pageInfo.hasNextPage) break;
        after = c.pageInfo.endCursor;
      }
      return all.map((c) => ({
        id: c.id,
        body: c.body ?? "",
        created_at: c.created_at,
        updated_at: c.updated_at,
        user: c.user?.login ?? "ghost",
        minimized: hidden.has(c.id),
        ...(c.author_association ? { association: c.author_association } : {}),
      }));
    },
    async minimizeComment(repo, id) {
      const res = await request("GET", `/repos/${repo}/issues/comments/${id}`);
      if (res.status === 404) return false;
      if (!res.ok) throw new GitHubError(`GitHub ${res.status} reading comment ${id}`, res.status);
      const { node_id } = (await res.json()) as { node_id: string };
      await gql(`mutation($id: ID!) { minimizeComment(input: { subjectId: $id, classifier: OUTDATED }) { minimizedComment { isMinimized } } }`, { id: node_id });
      return true;
    },
    async postComment(repo, n, body) {
      const c = await json<{ id: number; body: string; created_at: string; updated_at: string; user: { login: string } }>(
        "POST",
        `/repos/${repo}/issues/${n}/comments`,
        { body },
      );
      return { id: c.id, body: c.body, created_at: c.created_at, updated_at: c.updated_at, user: c.user.login };
    },
    async addLabels(repo, n, labels) {
      await json("POST", `/repos/${repo}/issues/${n}/labels`, { labels });
    },
    async createLabel(repo, label) {
      const res = await request("POST", `/repos/${repo}/labels`, { body: { name: label.name, color: label.color ?? "ededed", ...(label.description ? { description: label.description } : {}) } });
      if (res.ok) return { created: true };
      if (res.status === 422) {
        const body = (await res.json().catch(() => ({}))) as { errors?: { code?: string }[] };
        if (body.errors?.some((e) => e.code === "already_exists")) return { created: false };
        throw new GitHubError(`GitHub 422 creating the label "${label.name}"`, 422, false);
      }
      if (res.status === 403 || res.status === 404) throw new GitHubError(`This connection can't create labels on ${repo}; use the script instead.`, res.status, false);
      throw new GitHubError(`GitHub ${res.status} creating a label`, res.status);
    },
    async removeLabel(repo, n, label) {
      const res = await request("DELETE", `/repos/${repo}/issues/${n}/labels/${encodeURIComponent(label)}`);
      if (!res.ok && res.status !== 404) throw new GitHubError(`GitHub ${res.status} removing a label`, res.status);
    },
    async addAssignees(repo, n, logins) {
      await json("POST", `/repos/${repo}/issues/${n}/assignees`, { assignees: logins });
    },
    async removeAssignees(repo, n, logins) {
      const res = await request("DELETE", `/repos/${repo}/issues/${n}/assignees`, { body: { assignees: logins } });
      if (!res.ok) throw new GitHubError(`GitHub ${res.status} removing assignees`, res.status);
    },
    async closeIssue(repo, n, reason) {
      await json("PATCH", `/repos/${repo}/issues/${n}`, { state: "closed", state_reason: reason });
    },
    async reopenIssue(repo, n) {
      await json("PATCH", `/repos/${repo}/issues/${n}`, { state: "open" });
    },
    async updateIssue(repo, n, o) {
      return toIssue(repo, await json<RestIssue>("PATCH", `/repos/${repo}/issues/${n}`, { ...(o.title !== undefined ? { title: o.title } : {}), ...(o.body !== undefined ? { body: o.body } : {}) }));
    },
    async closePR(repo, n) {
      await json("PATCH", `/repos/${repo}/pulls/${n}`, { state: "closed" });
    },
    async deleteComment(repo, id) {
      const res = await request("DELETE", `/repos/${repo}/issues/comments/${id}`);
      if (!res.ok && res.status !== 404) throw new GitHubError(`GitHub ${res.status} deleting a comment`, res.status);
    },
    async permission(repo, login) {
      let p: Permission = "none";
      try {
        const r = await json<{ permission: string; role_name?: string }>(
          "GET",
          `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
        );
        // A role an organization made has a name of its own: `permission` then says what it comes to.
        const known = (x: string | undefined) => (["admin", "maintain", "write", "triage", "read"].includes(x ?? "") ? (x as Permission) : undefined);
        p = known(r.role_name) ?? known(r.permission) ?? "none";
      } catch (e) {
        if (!(e instanceof GitHubError) || e.status !== 404) throw e;
      }
      return p;
    },
    async labelEvents(repo, n) {
      // The newest `labeled` event per label says who added it last (a label taken off and put back counts from the put back).
      const events = await paged<{ event: string; created_at: string; actor?: { login: string } | null; label?: { name: string } | null }>(`/repos/${repo}/issues/${n}/events`, 10);
      const last = new Map<string, LabelEvent>();
      for (const e of events) {
        if (!e.label?.name) continue;
        if (e.event === "labeled") last.set(e.label.name, { label: e.label.name, by: e.actor?.login ?? "ghost", at: e.created_at });
        else if (e.event === "unlabeled") last.delete(e.label.name);
      }
      return [...last.values()];
    },
    async lastEdit(repo, n) {
      const [owner, name] = split(repo);
      type Rename = { createdAt: string; actor: { login: string } | null };
      // `lastEditedAt` is the body's: a new title is an event of its own.
      const renamed = "timelineItems(itemTypes: [RENAMED_TITLE_EVENT], last: 1) { nodes { ... on RenamedTitleEvent { createdAt actor { login } } } }";
      const d = await gql<{ repository: { issueOrPullRequest: { lastEditedAt: string | null; editor: { login: string } | null; timelineItems?: { nodes: Rename[] } } | null } | null }>(
        `query($owner: String!, $name: String!, $n: Int!) {
          repository(owner: $owner, name: $name) {
            issueOrPullRequest(number: $n) {
              ... on Issue { lastEditedAt editor { login } ${renamed} }
              ... on PullRequest { lastEditedAt editor { login } ${renamed} }
            }
          }
        }`,
        { owner, name, n },
      );
      const x = d.repository?.issueOrPullRequest;
      const title = x?.timelineItems?.nodes.at(-1);
      if (title && (!x?.lastEditedAt || Date.parse(title.createdAt) > Date.parse(x.lastEditedAt))) return { editedAt: title.createdAt, editor: title.actor?.login ?? null };
      return { editedAt: x?.lastEditedAt ?? null, editor: x?.editor?.login ?? null };
    },
    async editsSince(repo, n, since) {
      const [owner, name] = split(repo);
      const all = `userContentEdits(first: 100) { totalCount nodes { editedAt editor { login } } }
        timelineItems(itemTypes: [RENAMED_TITLE_EVENT], last: 100) { nodes { ... on RenamedTitleEvent { createdAt actor { login } } } }`;
      type Who = { login: string } | null;
      const d = await gql<{ repository: { issueOrPullRequest: { userContentEdits: { totalCount: number; nodes: ({ editedAt: string; editor: Who } | null)[] } | null; timelineItems: { nodes: ({ createdAt: string; actor: Who } | null)[] } } | null } | null }>(
        `query($owner: String!, $name: String!, $n: Int!) {
          repository(owner: $owner, name: $name) {
            issueOrPullRequest(number: $n) {
              ... on Issue { ${all} }
              ... on PullRequest { ${all} }
            }
          }
        }`,
        { owner, name, n },
      );
      const x = d.repository?.issueOrPullRequest;
      if (!x) throw new GitHubError(`${repo}#${n} can't be read`, 404, false);
      const edits = x.userContentEdits?.nodes ?? [];
      if ((x.userContentEdits?.totalCount ?? 0) > edits.length) throw new GitHubError(`${repo}#${n} was edited too many times to check`, 400, false);
      const list = [...edits.map((e) => (e ? { at: e.editedAt, by: e.editor?.login ?? null } : null)), ...x.timelineItems.nodes.map((e) => (e ? { at: e.createdAt, by: e.actor?.login ?? null } : null))];
      if (list.includes(null)) throw new GitHubError(`An edit of ${repo}#${n} can't be read`, 400, false);
      return (list as Edit[]).filter((e) => Date.parse(e.at) > since);
    },

    async listOpenPRs(repo) {
      const [owner, name] = split(repo);
      const out: PullRequest[] = [];
      let after: string | null = null;
      for (let i = 0; i < 10; i++) {
        const d: {
          repository: { pullRequests: { nodes: GqlPR[]; pageInfo: { hasNextPage: boolean; endCursor: string } } };
        } = await gql(
          `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){
             pullRequests(states:OPEN,first:50,after:$after,orderBy:{field:CREATED_AT,direction:ASC}){
               nodes{${PR_FIELDS}} pageInfo{hasNextPage endCursor}}}}`,
          { owner, name, after },
        );
        out.push(...d.repository.pullRequests.nodes.map((p) => toPR(repo, p)));
        if (!d.repository.pullRequests.pageInfo.hasNextPage) break;
        after = d.repository.pullRequests.pageInfo.endCursor;
      }
      return out;
    },
    async getPR(repo, n) {
      const [owner, name] = split(repo);
      const d = await gql<{ repository: { pullRequest: GqlPR } }>(
        `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){${PR_FIELDS}}}}`,
        { owner, name, n },
      );
      return toPR(repo, d.repository.pullRequest);
    },
    async mergePR(repo, n, opts) {
      const r = await json<{ sha: string; merged: boolean }>("PUT", `/repos/${repo}/pulls/${n}/merge`, {
        merge_method: opts.method,
        commit_title: opts.subject,
        sha: opts.sha,
      });
      return { sha: r.sha };
    },
    async createIssue(repo, o) {
      return toIssue(repo, await json<RestIssue>("POST", `/repos/${repo}/issues`, { title: o.title, body: o.body, ...(o.labels?.length ? { labels: o.labels } : {}), ...(o.type ? { type: o.type } : {}) }));
    },
    async createPR(repo, o) {
      const pr = await json<{ number: number; html_url: string }>("POST", `/repos/${repo}/pulls`, {
        head: o.head,
        base: o.base,
        title: o.title,
        body: o.body,
        draft: !!o.draft,
      }).catch((e: unknown) => {
        // A branch with nothing on it that the base doesn't have: no retry will change that.
        if (e instanceof GitHubError && e.status === 422 && /no commits between/i.test(e.message))
          throw new GitHubError(`There's nothing to open a pull request for: ${o.head} has no commits that ${o.base} doesn't have (${e.message})`, 422, false);
        throw e;
      });
      return { number: pr.number, url: pr.html_url };
    },
    async findPR(repo, head) {
      const [owner, name] = split(repo);
      // Anyone can open pull requests from a fork's branch of the same name: look past all of them.
      let after: string | null = null;
      for (let page = 0; page < 50; page++) {
        const d: { repository: { pullRequests: { nodes: GqlPR[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } } } } = await gql(
          `query($owner:String!,$name:String!,$head:String!,$after:String){repository(owner:$owner,name:$name){pullRequests(states:OPEN,first:20,after:$after,headRefName:$head){pageInfo{hasNextPage endCursor} nodes{${PR_FIELDS}}}}}`,
          { owner, name, head, after },
        );
        const list = d.repository.pullRequests;
        const own = list.nodes.map((p) => toPR(repo, p)).find((p) => !p.isCrossRepository);
        if (own) return own;
        if (!list.pageInfo?.hasNextPage) return null;
        after = list.pageInfo.endCursor;
      }
      throw new GitHubError(`${repo} has too many open pull requests from branches named ${head} to find its own`, 400, false);
    },
    async markReady(repo, n) {
      const pr = await gh.getPR(repo, n);
      if (!pr.isDraft) return;
      await gql(`mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}`, { id: pr.id });
    },
    async setAutoMerge(repo, n, on, method) {
      const pr = await gh.getPR(repo, n);
      if (on)
        await gql(`mutation($id:ID!,$m:PullRequestMergeMethod!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$m}){pullRequest{number}}}`, { id: pr.id, m: (method ?? "merge").toUpperCase() });
      else if (pr.autoMerge) await gql(`mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{number}}}`, { id: pr.id });
    },
    async updateBranch(repo, n, expectedHead) {
      try {
        await json("PUT", `/repos/${repo}/pulls/${n}/update-branch`, expectedHead ? { expected_head_sha: expectedHead } : {});
        return { updated: true, conflict: false };
      } catch (e) {
        // 422: GitHub can't merge the base in (a conflict), or the head moved since it was read.
        if (e instanceof GitHubError && e.status === 422 && /conflict/i.test(e.message)) return { updated: false, conflict: true };
        throw e;
      }
    },
    async commitChecks(repo, ref) {
      const [owner, name] = split(repo);
      type Ctx = { __typename: string; name?: string; status?: string; conclusion?: string | null; detailsUrl?: string | null; context?: string; state?: string; targetUrl?: string | null };
      type Found = { repository: { object: { oid: string; statusCheckRollup: { state: string; contexts: { nodes: Ctx[]; pageInfo?: { hasNextPage: boolean; endCursor: string | null } } } | null } | null } };
      const read = (at: string, after: string | null) => gql<Found>(
        `query($owner:String!,$name:String!,$ref:String!,$after:String){repository(owner:$owner,name:$name){object(expression:$ref){... on Commit{oid statusCheckRollup{state contexts(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{__typename ... on CheckRun{name status conclusion detailsUrl} ... on StatusContext{context state targetUrl}}}}}}}}`,
        { owner, name, ref: at, after },
      );
      const o = (await read(ref, null)).repository.object;
      if (!o) throw new GitHubError(`${repo} has no commit ${ref}`, 404, false);
      const nodes = [...(o.statusCheckRollup?.contexts.nodes ?? [])];
      // The rest of the same commit's: a branch may move while its pages are read.
      for (let info = o.statusCheckRollup?.contexts.pageInfo; info?.hasNextPage; ) {
        const more = (await read(o.oid, info.endCursor)).repository.object?.statusCheckRollup?.contexts;
        if (!more) throw new GitHubError(`The checks of ${repo}@${o.oid.slice(0, 12)} can't be read to the end`, 502);
        nodes.push(...more.nodes);
        info = more.pageInfo;
      }
      const checks = nodes.map((c) =>
        c.__typename === "CheckRun"
          ? { name: c.name ?? "", status: c.status ?? "", conclusion: c.conclusion ?? null, url: c.detailsUrl ?? null }
          : { name: c.context ?? "", status: c.state === "PENDING" || c.state === "EXPECTED" ? "IN_PROGRESS" : "COMPLETED", conclusion: c.state === "PENDING" || c.state === "EXPECTED" ? null : (c.state ?? null), url: c.targetUrl ?? null },
      );
      return { sha: o.oid, state: o.statusCheckRollup?.state ?? null, checks };
    },
    async listReviews(repo, n) {
      const all = await paged<{ id: number; user: { login: string } | null; state: string; body: string | null; submitted_at: string | null; author_association?: string }>(`/repos/${repo}/pulls/${n}/reviews`, 3);
      return all.map((r) => ({ id: r.id, user: r.user?.login ?? "ghost", state: r.state, body: r.body ?? "", submitted_at: r.submitted_at, ...(r.author_association ? { association: r.author_association } : {}) }));
    },
    async submitReview(repo, n, o) {
      await json("POST", `/repos/${repo}/pulls/${n}/reviews`, { event: o.event, ...(o.body ? { body: o.body } : {}), ...(o.sha ? { commit_id: o.sha } : {}) });
    },
    async ensureBranch(repo, branch) {
      const enc = branch.split("/").map(encodeURIComponent).join("/");
      const res = await request("GET", `/repos/${repo}/git/ref/heads/${enc}`);
      if (res.ok) return;
      if (res.status !== 404) throw new GitHubError(`GitHub ${res.status} looking for branch ${branch}`, res.status);
      const info = await json<RepoInfo>("GET", `/repos/${repo}`);
      const base = await json<{ object: { sha: string } }>("GET", `/repos/${repo}/git/ref/heads/${info.default_branch.split("/").map(encodeURIComponent).join("/")}`);
      await json("POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: base.object.sha });
    },
    async putFile(repo, path, branch, base64, message) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      await json("PUT", `/repos/${repo}/contents/${encoded}`, { message, content: base64, branch });
    },
    async branchHead(repo, branch) {
      const res = await request("GET", `/repos/${repo}/git/ref/heads/${branch.split("/").map(encodeURIComponent).join("/")}`);
      if (res.status === 404) return null;
      return (await parsed<{ object: { sha: string } }>(res, "GET", "a branch")).object.sha;
    },
    async deleteBranch(repo, branch) {
      const res = await request("DELETE", `/repos/${repo}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`);
      if (!res.ok && res.status !== 404 && res.status !== 422) {
        throw new GitHubError(`GitHub ${res.status} deleting a branch`, res.status);
      }
    },

  };
  return gh;
}


/** Quote a label for a search query. */
export function qLabel(label: string): string {
  return `label:"${label.replace(/"/g, "")}"`;
}

export function shortRef(repos: { repo: string; short: string }[], repo: string, n: number): string {
  const r = repos.find((x) => x.repo.toLowerCase() === repo.toLowerCase());
  return `${r?.short ?? repo}#${n}`;
}

// ───────────────────────────── shared clients ─────────────────────────────

/**
 * One client per token, shared by every GitHub connector that uses it, so the rate-limit
 * cooldowns, write spacing and ETag cache cover everything this machine sends with that token.
 * Keyed by a hash of the token; the token itself is never kept outside the client.
 */
const shared = new Map<string, Promise<GitHub>>();

/** Tests install a fake here. Under vitest a real client is refused unless one is installed. */
/** How a shared client signs in: `gh`, a token, or a GitHub App. */
export interface SharedAuth {
  apiBase?: string;
  token?: string;
  app?: { appId: string; privateKey: string; installationId?: string; repos?: string[] };
}

let override: ((o: SharedAuth) => GitHub) | null = null;

export function setGitHubFactoryForTests(f: ((o: SharedAuth) => GitHub) | null) {
  override = f;
  shared.clear();
}

export function tokenKey(token: string, apiBase = "https://api.github.com"): string {
  return createHash("sha256").update(`${apiBase}
${token}`).digest("hex").slice(0, 16);
}

/** The installation found for an app and repo set, so the lookup is made once. Failures aren't kept. */
const installations = new Map<string, Promise<string>>();

/**
 * The shared client for a GitHub App installation. Every project on the same installation gets the
 * same client, so they share its rate-limit pauses, ETag cache and search slot. Without an
 * installation id it's found from the repos first (once per app and repo set).
 */
export async function sharedAppClient(app: NonNullable<SharedAuth["app"]>, apiBase?: string, make?: (a: typeof app, installationId: string) => GitHub | Promise<GitHub>): Promise<GitHub> {
  let installation = app.installationId?.trim();
  if (!installation) {
    const ik = tokenKey(`inst:${app.appId}:${[...(app.repos ?? [])].map((r) => r.toLowerCase()).sort().join(",")}:${app.privateKey}`, apiBase);
    let p = installations.get(ik);
    if (!p) {
      p = new AppTokens({ ...app, apiBase }).installationId();
      installations.set(ik, p);
      p.catch(() => installations.delete(ik));
    }
    installation = await p;
  }
  const key = tokenKey(`app:${app.appId}:${installation}:${app.privateKey}`, apiBase);
  let gh = shared.get(key);
  if (!gh) {
    const id = installation;
    gh = Promise.resolve().then(() => (make ?? ((a, i) => makeAppClient(a, i, apiBase)))({ ...app, installationId: id }, id));
    shared.set(key, gh);
    gh.catch(() => shared.delete(key));
  }
  return gh;
}

function makeAppClient(a: NonNullable<SharedAuth["app"]>, id: string, apiBase?: string): Promise<GitHub> {
  const tokens = new AppTokens({ ...a, installationId: id, apiBase });
  return createGitHub({ apiBase, auth: { token: () => tokens.token(), invalidate: () => tokens.invalidate(), login: () => tokens.botLogin() } });
}

/** The shared client for a token (from `gh auth token` when none is given), or for a GitHub App installation. */
export async function sharedGitHub(o: SharedAuth = {}): Promise<GitHub> {
  if (override) return override(o);
  if (process.env.VITEST) throw new GitHubError("Refusing to reach GitHub from a test: install a fake with setGitHubFactoryForTests.", 500);
  if (o.app) return sharedAppClient(o.app, o.apiBase);
  const token = o.token ?? (await ghToken());
  const key = tokenKey(token, o.apiBase);
  let gh = shared.get(key);
  if (!gh) {
    gh = createGitHub({ token, apiBase: o.apiBase });
    shared.set(key, gh);
    gh.catch(() => shared.delete(key));
  }
  return gh;
}
