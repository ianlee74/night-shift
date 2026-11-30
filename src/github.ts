import { spawn } from "node:child_process";
import { run } from "./exec.js";

/**
 * GitHub client. The token comes from `gh auth token` when a client is created and lives only in
 * this object's closure: it is never written to disk, logged, or put in an error message (SPEC §10).
 * Jobs depend on the `GitHub` interface only, so tests can use an in-memory fake.
 */

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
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
}

export interface Comment {
  id: number;
  body: string;
  created_at: string;
  updated_at: string;
  user: string;
}

export interface IssueEvent {
  event: string;
  created_at: string;
  actor: string;
  assignee?: string;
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
  /**
   * The PR's conversation comments, oldest first, when the listing was asked for them and they all
   * fit in it. Undefined means "read them with listComments".
   */
  comments?: Comment[];
}

export type Permission = "admin" | "maintain" | "write" | "triage" | "read" | "none";

export interface GitHub {
  viewerLogin(): Promise<string>;
  repo(repo: string): Promise<RepoInfo>;
  labelNames(repo: string): Promise<string[]>;
  createLabel(repo: string, name: string, color: string, description: string): Promise<void>;
  /** File text on a branch, or null if it doesn't exist. */
  fileText(repo: string, path: string, ref: string): Promise<string | null>;
  /** Number of results for a search query (issues and PRs). */
  searchCount(query: string): Promise<number>;
  rateLimit(): Promise<{ remaining: number; limit: number; reset: Date }>;

  listIssues(repo: string, opts: { label?: string; state?: "open" | "closed" | "all" }): Promise<Issue[]>;
  /** Issues matching a search query in one repo, oldest first (at most 300). */
  searchIssues(query: string, repo: string): Promise<Issue[]>;
  getIssue(repo: string, n: number): Promise<Issue>;
  listComments(repo: string, n: number): Promise<Comment[]>;
  postComment(repo: string, n: number, body: string): Promise<Comment>;
  updateComment(repo: string, id: number, body: string): Promise<void>;
  addLabels(repo: string, n: number, labels: string[]): Promise<void>;
  removeLabel(repo: string, n: number, label: string): Promise<void>;
  addAssignees(repo: string, n: number, logins: string[]): Promise<void>;
  removeAssignees(repo: string, n: number, logins: string[]): Promise<void>;
  issueEvents(repo: string, n: number): Promise<IssueEvent[]>;
  closeIssue(repo: string, n: number, reason: "completed" | "not_planned"): Promise<void>;
  updatePRBody(repo: string, n: number, body: string): Promise<void>;
  permission(repo: string, login: string): Promise<Permission>;

  listOpenPRs(repo: string): Promise<PullRequest[]>;
  /**
   * Open PRs in several repos in one GraphQL query (more pages only for repos that need them),
   * oldest first per repo. With `comments`, each PR carries its comments when there are at most 100.
   */
  listOpenPRsIn(repos: string[], opts?: { comments?: boolean }): Promise<PullRequest[]>;
  getPR(repo: string, n: number): Promise<PullRequest>;
  /** Merged PRs carrying a label, newest first, merged at or after `since`. */
  /** PRs merged since a time, newest first. */
  listMergedPRs(repo: string, since: string): Promise<PullRequest[]>;
  mergePR(
    repo: string,
    n: number,
    opts: { method: "merge" | "squash" | "rebase"; subject: string; sha: string },
  ): Promise<{ sha: string }>;
  deleteBranch(repo: string, branch: string): Promise<void>;

  workflowExists(repo: string, file: string): Promise<boolean>;
  dispatchWorkflow(repo: string, file: string, ref: string, inputs: Record<string, string>): Promise<void>;
  /** Opens a PR that adds or replaces files on a new branch from the default branch. */
  openFilesPR(
    repo: string,
    opts: { branch: string; title: string; body: string; files: { path: string; content: string }[]; labels: string[] },
  ): Promise<{ number: number; url: string }>;
  listOpenPRsWithLabel(repo: string, label: string): Promise<{ number: number; url: string; title: string }[]>;
  /** Writes an Actions secret. The value goes to `gh secret set` on stdin, never on a command line. */
  setSecret(repo: string, name: string, value: string): Promise<void>;
  secretExists(repo: string, name: string): Promise<boolean>;
  /** When GitHub's rate limit has REST or GraphQL calls paused, the time they resume. */
  blockedUntil?(): Date | null;
}

export interface GitHubOptions {
  apiBase?: string;
  /** For tests; otherwise `gh auth token`. */
  token?: string;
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
  number title body state isDraft isCrossRepository baseRefName headRefName headRefOid baseRefOid
  mergeable mergeStateStatus createdAt mergedAt url
  mergeCommit { message }
  author { login }
  labels(first: 50) { nodes { name } }
  closingIssuesReferences(first: 20) { nodes { number repository { nameWithOwner } } }
  commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
`;

/** Comments fetched with a PR listing; beyond this many, callers read them through REST. */
const PR_COMMENTS_MAX = 100;
const PR_COMMENT_FIELDS = `
  comments(last: ${PR_COMMENTS_MAX}) { totalCount nodes { fullDatabaseId body createdAt updatedAt author { login __typename } } }
`;

interface GqlComment {
  /** BigInt, sent as a string: comment ids no longer fit the 32-bit `databaseId`. */
  fullDatabaseId: string;
  body: string;
  createdAt: string;
  updatedAt: string;
  author: { login: string; __typename: string } | null;
}

function toComment(c: GqlComment): Comment {
  // REST names bot accounts "<name>[bot]"; GraphQL gives the bare name.
  const login = c.author ? (c.author.__typename === "Bot" ? `${c.author.login}[bot]` : c.author.login) : "ghost";
  return { id: Number(c.fullDatabaseId), body: c.body ?? "", created_at: c.createdAt, updated_at: c.updatedAt, user: login };
}

interface GqlPR {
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
  mergeCommit: { message: string } | null;
  author: { login: string } | null;
  labels: { nodes: { name: string }[] };
  closingIssuesReferences: { nodes: { number: number; repository: { nameWithOwner: string } }[] };
  commits: { nodes: { commit: { statusCheckRollup: { state: string } | null } }[] };
  comments?: { totalCount: number; nodes: GqlComment[] };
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
    ...(p.comments && p.comments.totalCount <= p.comments.nodes.length ? { comments: p.comments.nodes.map(toComment) } : {}),
  };
}

interface RestIssue {
  number: number;
  title: string;
  state: "open" | "closed";
  created_at: string;
  closed_at: string | null;
  labels: ({ name: string } | string)[];
  assignees: { login: string }[] | null;
  html_url: string;
  pull_request?: unknown;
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
  };
}

function split(repo: string): [string, string] {
  const [o, n] = repo.split("/");
  return [o!, n!];
}

export async function createGitHub(opts: GitHubOptions = {}): Promise<GitHub> {
  const apiBase = opts.apiBase ?? "https://api.github.com";
  const token = opts.token ?? (await ghToken());
  const doFetch = opts.fetch ?? fetch;
  const now = opts.now ?? Date.now;
  const permCache = new Map<string, { p: Permission; at: number }>();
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
    const reset = Number(res.headers.get("x-ratelimit-reset"));
    let message = "";
    try {
      message = ((await res.clone().json()) as { message?: string }).message ?? "";
    } catch {}
    const limited = res.status === 429 || retryAfter > 0 || remaining === "0" || /rate limit/i.test(message);
    if (!limited) return;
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
        authorization: `Bearer ${token}`,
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
      const res = await doFetch(`${apiBase}${path}`, {
        method,
        headers,
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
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
    const res = await request(method, path, { body });
    if (!res.ok) {
      let detail = "";
      try {
        const j = (await res.json()) as { message?: string };
        if (j.message) detail = `: ${j.message.slice(0, 200)}`;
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
    const r = await json<{ data?: T; errors?: { message: string }[] }>("POST", "/graphql", { query, variables });
    if (r.errors?.length) throw new GitHubError(`GitHub GraphQL: ${r.errors[0]!.message.slice(0, 200)}`, 400);
    return r.data as T;
  }

  const gh: GitHub = {
    blockedUntil() {
      let latest = 0;
      for (const b of ["core", "graphql"] as const) {
        const u = blocked.get(b);
        if (u !== undefined && u > now() && u > latest) latest = u;
      }
      return latest ? new Date(latest) : null;
    },
    async viewerLogin() {
      return (await json<{ login: string }>("GET", "/user")).login;
    },
    async repo(repo) {
      return json<RepoInfo>("GET", `/repos/${repo}`);
    },
    async labelNames(repo) {
      return (await paged<{ name: string }>(`/repos/${repo}/labels`)).map((l) => l.name);
    },
    async createLabel(repo, name, color, description) {
      await json("POST", `/repos/${repo}/labels`, { name, color, description });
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
    async searchCount(query) {
      const r = await json<{ total_count: number }>("GET", `/search/issues?per_page=1&q=${encodeURIComponent(query)}`);
      return r.total_count;
    },
    async rateLimit() {
      const r = await json<{ resources: { core: { remaining: number; limit: number; reset: number } } }>(
        "GET",
        "/rate_limit",
      );
      const c = r.resources.core;
      return { remaining: c.remaining, limit: c.limit, reset: new Date(c.reset * 1000) };
    },

    async listIssues(repo, opts) {
      const q = new URLSearchParams({ state: opts.state ?? "open", sort: "created", direction: "asc" });
      if (opts.label) q.set("labels", opts.label);
      const all = await paged<RestIssue>(`/repos/${repo}/issues?${q}`, 10);
      return all.filter((i) => !i.pull_request).map((i) => toIssue(repo, i));
    },
    async searchIssues(query, repo) {
      const out: Issue[] = [];
      for (let page = 1; page <= 3; page++) {
        const r = await json<{ items: RestIssue[] }>(
          "GET",
          `/search/issues?per_page=100&page=${page}&sort=created&order=asc&q=${encodeURIComponent(query)}`,
        );
        out.push(...r.items.filter((i) => !i.pull_request).map((i) => toIssue(repo, i)));
        if (r.items.length < 100) break;
      }
      return out;
    },
    async getIssue(repo, n) {
      return toIssue(repo, await json<RestIssue>("GET", `/repos/${repo}/issues/${n}`));
    },
    async listComments(repo, n) {
      const all = await paged<{ id: number; body: string; created_at: string; updated_at: string; user: { login: string } | null }>(
        `/repos/${repo}/issues/${n}/comments`,
      );
      return all.map((c) => ({
        id: c.id,
        body: c.body ?? "",
        created_at: c.created_at,
        updated_at: c.updated_at,
        user: c.user?.login ?? "ghost",
      }));
    },
    async postComment(repo, n, body) {
      const c = await json<{ id: number; body: string; created_at: string; updated_at: string; user: { login: string } }>(
        "POST",
        `/repos/${repo}/issues/${n}/comments`,
        { body },
      );
      return { id: c.id, body: c.body, created_at: c.created_at, updated_at: c.updated_at, user: c.user.login };
    },
    async updateComment(repo, id, body) {
      await json("PATCH", `/repos/${repo}/issues/comments/${id}`, { body });
    },
    async addLabels(repo, n, labels) {
      await json("POST", `/repos/${repo}/issues/${n}/labels`, { labels });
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
    async issueEvents(repo, n) {
      const all = await paged<{ event: string; created_at: string; actor: { login: string } | null; assignee?: { login: string } }>(
        `/repos/${repo}/issues/${n}/events`,
      );
      return all.map((e) => ({
        event: e.event,
        created_at: e.created_at,
        actor: e.actor?.login ?? "ghost",
        assignee: e.assignee?.login,
      }));
    },
    async closeIssue(repo, n, reason) {
      await json("PATCH", `/repos/${repo}/issues/${n}`, { state: "closed", state_reason: reason });
    },
    async updatePRBody(repo, n, body) {
      await json("PATCH", `/repos/${repo}/pulls/${n}`, { body });
    },
    async permission(repo, login) {
      const key = `${repo}|${login}`.toLowerCase();
      const hit = permCache.get(key);
      if (hit && Date.now() - hit.at < 10 * 60_000) return hit.p;
      let p: Permission = "none";
      try {
        const r = await json<{ permission: string; role_name?: string }>(
          "GET",
          `/repos/${repo}/collaborators/${encodeURIComponent(login)}/permission`,
        );
        const role = (r.role_name ?? r.permission) as Permission;
        p = ["admin", "maintain", "write", "triage", "read"].includes(role) ? role : "none";
      } catch (e) {
        if (!(e instanceof GitHubError) || e.status !== 404) throw e;
      }
      permCache.set(key, { p, at: Date.now() });
      return p;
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
    async listOpenPRsIn(repos, o = {}) {
      if (!repos.length) return [];
      const fields = o.comments ? `${PR_FIELDS}${PR_COMMENT_FIELDS}` : PR_FIELDS;
      // With comments a page is heavier, so take fewer PRs per page.
      const first = o.comments ? 25 : 50;
      const byRepo = new Map<string, PullRequest[]>(repos.map((r) => [r, []]));
      let pending = repos.map((repo) => ({ repo, after: null as string | null }));
      // Up to 500 open PRs per repo either way.
      const rounds = Math.ceil(500 / first);
      for (let round = 0; round < rounds && pending.length; round++) {
        const vars: Record<string, unknown> = {};
        const decl: string[] = [];
        const parts = pending.map((x, i) => {
          const [owner, name] = split(x.repo);
          vars[`o${i}`] = owner;
          vars[`n${i}`] = name;
          vars[`a${i}`] = x.after;
          decl.push(`$o${i}:String!,$n${i}:String!,$a${i}:String`);
          return `r${i}:repository(owner:$o${i},name:$n${i}){pullRequests(states:OPEN,first:${first},after:$a${i},orderBy:{field:CREATED_AT,direction:ASC}){nodes{${fields}} pageInfo{hasNextPage endCursor}}}`;
        });
        const d = await gql<Record<string, { pullRequests: { nodes: GqlPR[]; pageInfo: { hasNextPage: boolean; endCursor: string } } }>>(
          `query(${decl.join(",")}){${parts.join(" ")}}`,
          vars,
        );
        const next: typeof pending = [];
        pending.forEach((x, i) => {
          const conn = d[`r${i}`]!.pullRequests;
          byRepo.get(x.repo)!.push(...conn.nodes.map((n) => toPR(x.repo, n)));
          if (conn.pageInfo.hasNextPage) next.push({ repo: x.repo, after: conn.pageInfo.endCursor });
        });
        pending = next;
      }
      return [...byRepo.values()].flat();
    },
    async getPR(repo, n) {
      const [owner, name] = split(repo);
      const d = await gql<{ repository: { pullRequest: GqlPR } }>(
        `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){${PR_FIELDS}}}}`,
        { owner, name, n },
      );
      return toPR(repo, d.repository.pullRequest);
    },
    async listMergedPRs(repo, since) {
      const [owner, name] = split(repo);
      const out: PullRequest[] = [];
      let after: string | null = null;
      for (let i = 0; i < 10; i++) {
        const d: {
          repository: { pullRequests: { nodes: GqlPR[]; pageInfo: { hasNextPage: boolean; endCursor: string } } };
        } = await gql(
          `query($owner:String!,$name:String!,$after:String){repository(owner:$owner,name:$name){
             pullRequests(states:MERGED,first:50,after:$after,orderBy:{field:UPDATED_AT,direction:DESC}){
               nodes{${PR_FIELDS}} pageInfo{hasNextPage endCursor}}}}`,
          { owner, name, after },
        );
        const nodes = d.repository.pullRequests.nodes.map((p) => toPR(repo, p));
        out.push(...nodes.filter((p) => p.mergedAt && p.mergedAt >= since));
        if (!d.repository.pullRequests.pageInfo.hasNextPage) break;
        if (nodes.every((p) => (p.mergedAt ?? "") < since)) break;
        after = d.repository.pullRequests.pageInfo.endCursor;
      }
      return out.sort((a, b) => (b.mergedAt ?? "").localeCompare(a.mergedAt ?? ""));
    },
    async mergePR(repo, n, opts) {
      const r = await json<{ sha: string; merged: boolean }>("PUT", `/repos/${repo}/pulls/${n}/merge`, {
        merge_method: opts.method,
        commit_title: opts.subject,
        sha: opts.sha,
      });
      return { sha: r.sha };
    },
    async deleteBranch(repo, branch) {
      const res = await request("DELETE", `/repos/${repo}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`);
      if (!res.ok && res.status !== 404 && res.status !== 422) {
        throw new GitHubError(`GitHub ${res.status} deleting a branch`, res.status);
      }
    },

    async workflowExists(repo, file) {
      const res = await request("GET", `/repos/${repo}/actions/workflows/${encodeURIComponent(file)}`);
      if (res.status === 404) return false;
      if (!res.ok) throw new GitHubError(`GitHub ${res.status} reading workflow`, res.status);
      return true;
    },
    async dispatchWorkflow(repo, file, ref, inputs) {
      await json("POST", `/repos/${repo}/actions/workflows/${encodeURIComponent(file)}/dispatches`, { ref, inputs });
    },
    async openFilesPR(repo, opts) {
      const info = await gh.repo(repo);
      const base = await json<{ object: { sha: string } }>(
        "GET",
        `/repos/${repo}/git/ref/heads/${encodeURIComponent(info.default_branch)}`,
      );
      await json("POST", `/repos/${repo}/git/refs`, { ref: `refs/heads/${opts.branch}`, sha: base.object.sha });
      for (const f of opts.files) {
        const encoded = f.path.split("/").map(encodeURIComponent).join("/");
        let sha: string | undefined;
        const existing = await request("GET", `/repos/${repo}/contents/${encoded}?ref=${encodeURIComponent(opts.branch)}`);
        if (existing.ok) sha = ((await existing.json()) as { sha: string }).sha;
        await json("PUT", `/repos/${repo}/contents/${encoded}`, {
          message: opts.title,
          content: Buffer.from(f.content, "utf8").toString("base64"),
          branch: opts.branch,
          ...(sha ? { sha } : {}),
        });
      }
      const pr = await json<{ number: number; html_url: string }>("POST", `/repos/${repo}/pulls`, {
        title: opts.title,
        body: opts.body,
        head: opts.branch,
        base: info.default_branch,
      });
      if (opts.labels.length) await gh.addLabels(repo, pr.number, opts.labels);
      return { number: pr.number, url: pr.html_url };
    },
    async listOpenPRsWithLabel(repo, label) {
      const all = await paged<RestIssue>(`/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}`, 3);
      return all.filter((i) => i.pull_request).map((i) => ({ number: i.number, url: i.html_url, title: i.title }));
    },
    async setSecret(repo, name, value) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(name)) throw new Error("bad secret name");
      const r = await runWithStdin("gh", ["secret", "set", name, "--repo", repo], value);
      if (r.code !== 0) throw new GitHubError(`gh secret set failed (exit ${r.code})`, 500);
    },
    async secretExists(repo, name) {
      const res = await request("GET", `/repos/${repo}/actions/secrets/${encodeURIComponent(name)}`);
      if (res.status === 404) return false;
      if (!res.ok) throw new GitHubError(`GitHub ${res.status} reading secret metadata`, res.status);
      return true;
    },
  };
  return gh;
}

function runWithStdin(file: string, args: string[], input: string): Promise<{ code: number }> {
  return new Promise((resolve) => {
    const p = spawn(file, args, { stdio: ["pipe", "ignore", "ignore"], windowsHide: true });
    p.on("error", () => resolve({ code: 127 }));
    p.on("close", (code) => resolve({ code: code ?? 1 }));
    p.stdin.end(input);
  });
}

/** Quote a label for a search query. */
export function qLabel(label: string): string {
  return `label:"${label.replace(/"/g, "")}"`;
}

export function shortRef(repos: { repo: string; short: string }[], repo: string, n: number): string {
  const r = repos.find((x) => x.repo.toLowerCase() === repo.toLowerCase());
  return `${r?.short ?? repo}#${n}`;
}
