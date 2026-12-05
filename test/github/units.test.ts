import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createGitHub, RateLimitedError } from "../../src/github/client.js";
import { claimsOn, findAnswer, liveClaim, ownClaims, releaseClaim, renewClaim, tryClaim } from "../../src/github/coordinator.js";
import { claimsFrom, formatMarker, parseMarkers, winningClaim } from "../../src/github/markers.js";
import { bodyWithRunMarker, branchFor, fullRef, gateFailures, heldAt, linkedTickets, maintenanceProblem, mergeSubject, parseRef, runMarkerOf } from "../../src/github/pr.js";
import { parseProjectConfig } from "../../src/github/project-config.js";
import { labelsFor, orderQueue, readyQueue, triageQueue, type QueueConfig } from "../../src/github/queue.js";
import { addWorktree, pullShared, removeSession, removeWorktree, safeBranch, sharedCheckout } from "../../src/github/worktrees.js";
import { FakeGitHub, makePR } from "./fakes.js";

/**
 * The GitHub helpers ported from Night Shift 1, with their tests ported from legacy/test
 * (markers, coordinator, projectConfig, pure, repoLabels, queue, ratelimit, worktrees).
 */

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

describe("markers", () => {
  it("round-trips every kind", () => {
    const cases = [
      ["claim", { job: "triage", run: "r1", instance: "ian@box" }],
      ["run", { id: "r2", ticket: "game#142", job: "implement", instance: "ian@box", player_facing: "true" }],
      ["ready", { head: "abc1234", at: "2026-11-28T10:00:00Z" }],
      ["conflict", { head: "abc1234", base: "def5678", at: "2026-11-28T10:00:00Z" }],
      ["release-note", { tag: "v0.1.9", run: "r3" }],
      ["spec", { run: "r4" }],
      ["spec", { run: "r4", outcome: "ready" }],
      ["question", { run: "r5", job: "triage" }],
      ["hold", { head: "abc1234", at: "2026-11-28T10:00:00Z" }],
    ] as const;
    for (const [kind, fields] of cases) {
      const parsed = parseMarkers(`hello\n${formatMarker(kind, fields)}\nbye`);
      expect(parsed).toHaveLength(1);
      expect(parsed[0]!.kind).toBe(kind);
      expect(parsed[0]!.fields).toEqual(fields);
    }
  });

  it("ignores near-misses and unknown keys", () => {
    expect(parseMarkers("<!-- nightshift:claim job=triage run=r1 -->")).toEqual([]); // missing instance
    expect(parseMarkers("<!-- nightshift:claim job=deploy run=r1 instance=a -->")).toEqual([]); // bad job
    expect(parseMarkers("<!-- nightshift:claim job=triage run=r1 instance=a extra=1 -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:claim job=triage job=merge run=r1 instance=a -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:bogus run=r1 -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:run id=r ticket=game#1 job=implement instance=a player_facing=maybe -->")).toEqual([]);
    expect(parseMarkers("<!-- nightshift:ready head=zzz at=2026-11-28T10:00:00Z -->")).toEqual([]);
  });

  it("refuses unsafe values when formatting", () => {
    expect(() => formatMarker("spec", { run: "r1 --> <b>" })).toThrow();
    expect(() => formatMarker("spec", { run: "r1", other: "x" })).toThrow();
    expect(() => formatMarker("claim", { job: "triage", run: "r1" })).toThrow();
  });

  it("picks the earliest live claim", () => {
    const c = (id: number, at: string, body: string) => ({ id, created_at: at, body });
    const comments = [
      c(1, "2026-11-28T09:00:00Z", "<!-- nightshift:claim job=triage run=old instance=a -->\nReleased."),
      c(2, "2026-11-28T09:30:00Z", "<!-- nightshift:claim job=triage run=b1 instance=b -->"),
      c(3, "2026-11-28T09:31:00Z", "<!-- nightshift:claim job=triage run=c1 instance=c -->"),
      c(4, "2026-11-28T09:29:00Z", "<!-- nightshift:claim job=merge run=m1 instance=d -->"),
    ];
    const claims = claimsFrom(comments);
    expect(claims.find((x) => x.run === "old")!.released).toBe(true);
    const now = new Date("2026-11-28T10:00:00Z");
    expect(winningClaim(claims, "triage", 2 * 3600_000, now)!.run).toBe("b1");
    expect(winningClaim(claims, "triage", 29.5 * 60_000, now)!.run).toBe("c1");
    expect(winningClaim(claims, "merge", 15 * 60_000, now)).toBeUndefined();
  });
});

const R = "o/game";
const claimText = (run: string, instance: string, job = "implement") => `${formatMarker("claim", { job, run, instance })}\nImplementing.`;

describe("claims", () => {
  it("wins an uncontested claim", async () => {
    const f = new FakeGitHub();
    f.addIssue(R, 1);
    const c = await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc");
    expect(c?.commentId).toBeGreaterThan(0);
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")?.run).toBe("run-a");
  });

  it("loses to an earlier live claim and releases its own", async () => {
    const f = new FakeGitHub();
    f.perms.set("alice", "write");
    f.addIssue(R, 1);
    f.comment(R, 1, claimText("run-x", "alice@desk"), "alice", new Date(Date.now() - 60_000));
    const c = await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc");
    expect(c).toBeNull();
    expect(f.comments.get(`${R}#1`)!.at(-1)!.body.trimEnd().endsWith("Released.")).toBe(true);
  });

  it("ignores claims from people without write access", async () => {
    const f = new FakeGitHub();
    f.perms.set("mallory", "read");
    f.addIssue(R, 1);
    f.comment(R, 1, claimText("run-x", "mallory@pc"), "mallory", new Date(Date.now() - 60_000));
    expect(await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc")).not.toBeNull();
  });

  it("counts liveness from the last edit, so renewal keeps a claim alive", async () => {
    const f = new FakeGitHub();
    f.addIssue(R, 1);
    const c = (await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc"))!;
    const posted = f.comments.get(`${R}#1`)![0]!;
    posted.created_at = posted.updated_at = new Date(Date.now() - 3 * 3600_000).toISOString();
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")).toBeUndefined();
    await renewClaim(f.asGitHub(), c);
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")?.run).toBe("run-a");
    await releaseClaim(f.asGitHub(), c, "Done.");
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "implement")).toBeUndefined();
  });

  it("merge claims expire after 15 minutes", async () => {
    const f = new FakeGitHub();
    f.addIssue(R, 1);
    f.comment(R, 1, claimText("m1", "bot@pc", "merge"), "bot", new Date(Date.now() - 16 * 60_000));
    expect(liveClaim(await claimsOn(f.asGitHub(), R, 1), "merge")).toBeUndefined();
  });

  it("finds this machine's own unreleased claims", async () => {
    const f = new FakeGitHub();
    f.addIssue(R, 1);
    await tryClaim(f.asGitHub(), R, 1, "implement", "run-a", "bot@pc");
    f.comment(R, 1, claimText("run-b", "bot@other"));
    expect((await ownClaims(f.asGitHub(), R, 1, "bot@pc")).map((c) => c.runId)).toEqual(["run-a"]);
  });
});

describe("findAnswer", () => {
  it("finds the first unmarked write-access comment after the latest question", async () => {
    const f = new FakeGitHub();
    f.perms.set("owner", "admin");
    f.perms.set("player", "read");
    f.addIssue(R, 5);
    const t0 = Date.now() - 10_000;
    f.comment(R, 5, `${formatMarker("question", { run: "r1" })}\nWhich colour?`, "bot", new Date(t0));
    f.comment(R, 5, "Red please", "player", new Date(t0 + 1000));
    expect(await findAnswer(f.asGitHub(), R, 5)).toBeNull();
    const ans = f.comment(R, 5, "Blue.", "owner", new Date(t0 + 2000));
    expect(await findAnswer(f.asGitHub(), R, 5)).toEqual({ url: `https://github.com/${R}/issues/5#issuecomment-${ans.id}`, by: "owner" });
  });
});

describe("project config (Night Shift 1's project.yaml)", () => {
  it("accepts Night Shift 1's example and fills defaults", () => {
    const r = parseProjectConfig(fs.readFileSync("legacy/examples/reckless-realms.project.yaml", "utf8"));
    if (!r.ok) throw new Error(r.errors.join("\n"));
    expect(Object.keys(r.config.labels).sort()).toEqual(["manual_review", "needs_triage", "question", "ready"]);
    expect(r.config.jobs.implementation.interval_min).toBe(5);
  });

  it("fills every default for a minimal config", () => {
    const r = parseProjectConfig("version: 1\nname: X\nrepos:\n  - { repo: a/b, short: b, default: true }\n");
    if (!r.ok) throw new Error(r.errors.join("\n"));
    expect(r.config.labels.ready).toBe("ai-ready");
    expect(r.config.jobs.triage).toMatchObject({ enabled: true, cap_per_instance: 3, claim_hours: 2 });
    expect(r.config.jobs.pull_requests.merge_order).toEqual([]);
  });

  it("reports precise errors", () => {
    const bad = parseProjectConfig(
      ["version: 1", "name: X", "repos:", "  - { repo: a/b, short: b }", "  - { repo: nope, short: b, checkout: 'zzz:sub/' }", "jobs: { pull_requests: { merge_order: [q] } }"].join("\n"),
    );
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    const text = bad.errors.join("\n");
    expect(text).toMatch(/repos\.1\.repo: must be owner\/name/);
    expect(text).toMatch(/exactly one repo must have default: true/);
    expect(text).toMatch(/duplicate short name b/);
    expect(text).toMatch(/unknown repo zzz/);
    expect(text).toMatch(/merge_order\.0: unknown repo q/);
  });

  it("rejects bad YAML", () => {
    expect(parseProjectConfig("version: [1").ok).toBe(false);
  });

  it("rejects a repo left with no triage queue", () => {
    const r = parseProjectConfig("version: 1\nname: T\nrepos:\n  - { repo: o/a, short: a, default: true }\n  - { repo: o/b, short: b, labels: { needs_triage: null } }\n");
    expect(r.ok).toBe(false);
  });
});

describe("pull request helpers", () => {
  it("gate lists every failure, and leaves checks to GitHub", () => {
    const pr = makePR({ repo: R, number: 1, isDraft: true, checks: "FAILURE", mergeStateStatus: "BLOCKED", baseRefName: "dev" });
    expect(gateFailures(pr, { defaultBranch: "main", held: true })).toEqual(["draft", "state=BLOCKED", "base is dev", "held"]);
    expect(gateFailures(makePR({ repo: R, number: 2, checks: "FAILURE" }), { defaultBranch: "main" })).toEqual([]);
    expect(gateFailures(makePR({ repo: R, number: 3, mergeStateStatus: "HAS_HOOKS" }), { defaultBranch: "main" })).toEqual([]);
    expect(gateFailures(makePR({ repo: R, number: 4, mergeStateStatus: "UNSTABLE" }), { defaultBranch: "main" })).toEqual(["state=UNSTABLE"]);
  });

  it("builds the merge subject", () => {
    expect(mergeSubject(makePR({ repo: R, number: 9, headRefName: "claude/x" }), "[skip ci]")).toBe("Merge pull request #9 from o/claude/x [skip ci]");
    expect(mergeSubject(makePR({ repo: R, number: 9, headRefName: "claude/x" }), null)).toBe("Merge pull request #9 from o/claude/x");
  });

  it("treats same-repo PRs with an implement run marker as ours", () => {
    const body = bodyWithRunMarker("Fix", { runId: "r1", ticket: "o/game#1", instance: "me@pc", playerFacing: true });
    expect(runMarkerOf(makePR({ repo: R, number: 1, body }))).toMatchObject({ ticket: "o/game#1", playerFacing: true });
    expect(runMarkerOf(makePR({ repo: R, number: 1, body: "no marker" }))).toBeNull();
    expect(runMarkerOf(makePR({ repo: R, number: 1, body, isCrossRepository: true }))).toBeNull();
    expect(parseMarkers(body)[0]).toMatchObject({ kind: "run", fields: { id: "r1", job: "implement" } });
  });

  it("links tickets through closing refs and run markers, in lower case", () => {
    const body = bodyWithRunMarker("", { runId: "r", ticket: "O/Game#7", instance: "i", playerFacing: false });
    const l = linkedTickets([makePR({ repo: R, number: 1, closingIssues: [{ repo: "o/content", number: 2 }] }), makePR({ repo: R, number: 2, body })]);
    expect([...l].sort()).toEqual(["o/content#2", "o/game#7"]);
  });

  it("expands short refs and parses full ones", () => {
    const repos = [
      { repo: "o/game", short: "game" },
      { repo: "o/content", short: "content" },
    ];
    expect(fullRef(repos, "content#12")).toBe("o/content#12");
    expect(fullRef(repos, "O/Game#3")).toBe("o/game#3");
    expect(fullRef(repos, "nope#1")).toBeNull();
    expect(fullRef(repos, "game#0")).toBeNull();
    expect(parseRef("o/Game#4")).toEqual({ repo: "o/Game", number: 4 });
    expect(parseRef("game#4")).toBeNull();
  });

  it("finds holds, maintenance problems and safe branch names", () => {
    const m = parseMarkers(formatMarker("hold", { head: "abc1234", at: "2026-01-01T00:00:00Z" })).map((marker) => ({ marker }));
    expect(heldAt(m, "abc1234ffff")).toBe(true);
    expect(heldAt(m, "def")).toBe(false);
    expect(maintenanceProblem(makePR({ repo: R, number: 1, mergeable: "CONFLICTING" }))).toBe("conflict");
    expect(maintenanceProblem(makePR({ repo: R, number: 1, checks: "ERROR" }))).toBe("checks");
    expect(maintenanceProblem(makePR({ repo: R, number: 1, checks: "PENDING" }))).toBeNull();
    expect(branchFor("nightshift/", 12, "Fix the crash: on start!")).toBe("nightshift/12-fix-the-crash-on-start");
    expect(safeBranch("nightshift/12-x")).toBe(true);
    expect(safeBranch("-x")).toBe(false);
    expect(safeBranch("a..b")).toBe(false);
    expect(safeBranch("a b")).toBe(false);
  });
});

describe("queues and labels", () => {
  const cfg: QueueConfig = {
    labels: { needs_triage: "needs-triage", ready: "ai-ready", question: "question", manual_review: "needs-test" },
    queues: { triage: "label:bug" },
    repos: [
      { repo: "o/a" },
      { repo: "o/b", queues: { triage: "no:label" } },
      { repo: "o/c", labels: { needs_triage: "bugs", question: null } },
    ],
  };

  it("lays a repo's own names over the shared ones", () => {
    expect(labelsFor(cfg, "o/c")).toEqual({ needs_triage: "bugs", ready: "ai-ready", question: null, manual_review: "needs-test" });
    expect(labelsFor(cfg, "O/C").needs_triage).toBe("bugs");
  });

  it("picks the repo's queue search, then its own label, then the shared search, then the shared label", () => {
    expect(triageQueue(cfg, "o/b")).toEqual({ search: "no:label" });
    expect(triageQueue(cfg, "o/c")).toEqual({ label: "bugs" });
    expect(triageQueue(cfg, "o/a")).toEqual({ search: "label:bug" });
    expect(readyQueue(cfg, "o/a")).toEqual({ label: "ai-ready" });
    expect(readyQueue({ ...cfg, labels: { ...cfg.labels, ready: null } }, "o/a")).toBeNull();
  });

  it("puts ordered tickets first in that order, then the rest oldest first, ignoring stale refs and case", () => {
    const issue = (n: number, at: string) => ({ repo: "o/game", number: n, created_at: at });
    const items = [issue(1, "2026-01-01"), issue(2, "2026-01-02"), issue(3, "2026-01-03"), issue(4, "2026-01-04")];
    expect(orderQueue(items, ["O/Game#3", "o/game#99", "o/game#1"]).map((i) => i.number)).toEqual([3, 1, 2, 4]);
    expect(orderQueue(items, []).map((i) => i.number)).toEqual([1, 2, 3, 4]);
  });
});

// ───────────── the REST/GraphQL client, with a fake fetch and clock ─────────────

type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;

function client(handler: Handler, clock = { t: 1_000_000 }) {
  const seen: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return handler(url, init);
  }) as unknown as typeof fetch;
  const slept: number[] = [];
  const gh = createGitHub({
    apiBase: "https://gh.test",
    token: "t",
    fetch: fetchFn,
    now: () => clock.t,
    sleep: async (ms) => {
      slept.push(ms);
      clock.t += ms;
    },
  });
  return { gh, seen, slept, clock };
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("GitHub client limits", () => {
  it("runs search calls one at a time", async () => {
    let active = 0;
    let most = 0;
    const { gh } = client(async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return json({ total_count: 1, items: [] });
    });
    const g = await gh;
    await Promise.all([g.searchCount("a"), g.searchCount("b"), g.searchIssues("c", "o/r"), g.searchCount("d")]);
    expect(most).toBe(1);
  });

  it("pauses a bucket on a secondary rate limit and fails fast until it lifts", async () => {
    let n = 0;
    const { gh, seen, clock } = client((url) => {
      n++;
      if (url.includes("/search/") && n === 1) return json({ message: "You have exceeded a secondary rate limit." }, 403, { "retry-after": "90" });
      return json(url.includes("/search/") ? { total_count: 2 } : { login: "me" });
    });
    const g = await gh;
    await expect(g.searchCount("x")).rejects.toBeInstanceOf(RateLimitedError);
    await expect(g.searchCount("x")).rejects.toThrow(/search calls paused/);
    expect(seen.length).toBe(1);
    expect(await g.viewerLogin()).toBe("me");
    expect(g.blockedUntil!()).toBeNull();
    clock.t += 91_000;
    expect(await g.searchCount("x")).toBe(2);
  });

  it("treats a permission 403 as an error, not a rate limit", async () => {
    const { gh } = client(() => json({ message: "Resource not accessible by integration" }, 403));
    const g = await gh;
    const err = await g.viewerLogin().catch((e: unknown) => e);
    expect(err).not.toBeInstanceOf(RateLimitedError);
    expect((err as Error).message).toMatch(/403/);
    expect(g.blockedUntil!()).toBeNull();
  });

  it("pauses REST until the reset time when the primary limit runs out", async () => {
    const clock = { t: 1_000_000 };
    const { gh } = client(() => json({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0", "x-ratelimit-reset": String(clock.t / 1000 + 600) }), clock);
    const g = await gh;
    await expect(g.viewerLogin()).rejects.toBeInstanceOf(RateLimitedError);
    expect(g.blockedUntil!()!.getTime()).toBe(clock.t + 600_000);
  });

  it("sends If-None-Match and answers a 304 from the kept copy", async () => {
    const { gh, seen } = client((_url, init) => {
      const h = init.headers as Record<string, string>;
      if (h["if-none-match"] === '"v1"') return new Response(null, { status: 304 });
      return json([{ number: 1, title: "A", state: "open", created_at: "2026-01-01", closed_at: null, labels: [], assignees: [], html_url: "u" }], 200, { etag: '"v1"' });
    });
    const g = await gh;
    const a = await g.listIssues("o/r", { label: "x" });
    const b = await g.listIssues("o/r", { label: "x" });
    expect(b).toEqual(a);
    expect((seen[1]!.init.headers as Record<string, string>)["if-none-match"]).toBe('"v1"');
  });

  it("spaces writes a second apart", async () => {
    const { gh, slept } = client(() => json({ id: 1, body: "x", created_at: "", updated_at: "", user: { login: "me" } }, 201));
    const g = await gh;
    await Promise.all([g.addLabels("o/r", 1, ["a"]), g.addLabels("o/r", 2, ["a"]), g.addLabels("o/r", 3, ["a"])]);
    expect(slept).toEqual([1000, 1000]);
  });

  it("doubles the pause on rate limits in a row and resets after a success", async () => {
    let limited = true;
    const { gh, clock } = client(() => (limited ? json({ message: "You have exceeded a secondary rate limit." }, 403) : json({ login: "me" })));
    const g = await gh;
    const pause = async () => {
      const e = (await g.viewerLogin().catch((x: unknown) => x)) as RateLimitedError;
      return e.until.getTime() - clock.t;
    };
    expect(await pause()).toBe(60_000);
    clock.t += 60_001;
    expect(await pause()).toBe(120_000);
    clock.t += 120_001;
    limited = false;
    expect(await g.viewerLogin()).toBe("me");
    limited = true;
    expect(await pause()).toBe(60_000);
  });

  it("lists every repo's open PRs in one query and pages only the repos that need it", async () => {
    const pr = (n: number, extra: Record<string, unknown> = {}) => ({
      number: n,
      title: `PR ${n}`,
      body: "",
      state: "OPEN",
      isDraft: false,
      isCrossRepository: false,
      baseRefName: "main",
      headRefName: `b${n}`,
      headRefOid: "a",
      baseRefOid: "b",
      mergeable: "MERGEABLE",
      mergeStateStatus: "CLEAN",
      createdAt: "2026-01-01",
      mergedAt: null,
      url: `u${n}`,
      mergeCommit: null,
      author: { login: "me" },
      labels: { nodes: [] },
      closingIssuesReferences: { nodes: [] },
      commits: { nodes: [] },
      ...extra,
    });
    const comment = (id: number, login: string, type = "User") => ({ fullDatabaseId: String(id), body: `c${id}`, createdAt: "t", updatedAt: "t", author: { login, __typename: type } });
    const queries: { query: string; variables: Record<string, unknown> }[] = [];
    const { gh } = client((_url, init) => {
      const q = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
      queries.push(q);
      if (queries.length === 1) {
        return json({
          data: {
            r0: { pullRequests: { nodes: [pr(1)], pageInfo: { hasNextPage: true, endCursor: "X" } } },
            r1: { pullRequests: { nodes: [pr(2, { comments: { totalCount: 2, nodes: [comment(10, "alice"), comment(11, "github-actions", "Bot")] } })], pageInfo: { hasNextPage: false, endCursor: "" } } },
          },
        });
      }
      return json({ data: { r0: { pullRequests: { nodes: [pr(3, { comments: { totalCount: 150, nodes: [comment(12, "bob")] } })], pageInfo: { hasNextPage: false, endCursor: "" } } } } });
    });
    const g = await gh;
    const prs = await g.listOpenPRsIn(["o/a", "o/b"], { comments: true });
    expect(queries).toHaveLength(2);
    expect(queries[0]!.query).toMatch(/r0:repository.*r1:repository/s);
    expect(queries[1]!.variables).toEqual({ o0: "o", n0: "a", a0: "X" });
    expect(prs.map((p) => `${p.repo}#${p.number}`)).toEqual(["o/a#1", "o/a#3", "o/b#2"]);
    expect(prs.find((p) => p.number === 2)!.comments!.map((c) => c.user)).toEqual(["alice", "github-actions[bot]"]);
    expect(prs.find((p) => p.number === 3)!.comments).toBeUndefined();
    expect(await g.listOpenPRsIn([])).toEqual([]);
  });
});

// ───────────── worktrees: real git against temp repos ─────────────

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();

/** A bare origin with one commit on main, and a clone of it on main. */
export function gitRepo(name: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `ns-git-${name}-`));
  const origin = path.join(root, `${name}.git`);
  fs.mkdirSync(origin);
  git(origin, "init", "--bare", "--quiet", "--initial-branch=main");
  const seed = path.join(root, "seed");
  execFileSync("git", ["clone", "--quiet", origin, seed]);
  git(seed, "checkout", "--quiet", "-B", "main");
  fs.writeFileSync(path.join(seed, "a.txt"), "1\n");
  git(seed, "add", "a.txt");
  git(seed, "commit", "--quiet", "-m", "one");
  git(seed, "push", "--quiet", "origin", "main");
  const clone = path.join(root, name);
  execFileSync("git", ["clone", "--quiet", origin, clone]);
  const push = (file: string, text: string) => {
    fs.writeFileSync(path.join(seed, file), text);
    git(seed, "add", file);
    git(seed, "commit", "--quiet", "-m", file);
    git(seed, "push", "--quiet", "origin", "main");
    return git(seed, "rev-parse", "HEAD");
  };
  return { root, origin, clone, push };
}

describe("shared checkouts and worktrees", () => {
  it("defaults other repos to siblings of the primary checkout, named after the repo", () => {
    const parsed = parseProjectConfig("version: 1\nname: T\nrepos:\n  - { repo: o/game, short: game, default: true }\n  - { repo: o/game-content, short: content }\n");
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const primary = path.join(os.tmpdir(), "code", "game");
    expect(sharedCheckout(parsed.config, { checkout: primary }, "o/game")).toBe(primary);
    expect(sharedCheckout(parsed.config, { checkout: primary }, "o/game-content")).toBe(path.join(os.tmpdir(), "code", "game-content"));
    expect(sharedCheckout(parsed.config, { checkout: primary, checkouts: { content: "X:/c" } }, "o/game-content")).toBe("X:/c");
  });

  it("fast-forwards a clean checkout on its default branch", async () => {
    const r = gitRepo("ff");
    const to = r.push("b.txt", "2\n");
    expect(await pullShared(r.clone, "main")).toMatchObject({ ok: true, moved: true, to });
    expect(git(r.clone, "rev-parse", "HEAD")).toBe(to);
    expect((await pullShared(r.clone, "main")).moved).toBe(false);
  });

  it("leaves a dirty, off-branch or diverged checkout alone", async () => {
    const dirty = gitRepo("dirty");
    dirty.push("b.txt", "2\n");
    fs.writeFileSync(path.join(dirty.clone, "a.txt"), "local edit\n");
    const before = git(dirty.clone, "rev-parse", "HEAD");
    expect(await pullShared(dirty.clone, "main")).toMatchObject({ ok: false, moved: false });
    expect(git(dirty.clone, "rev-parse", "HEAD")).toBe(before);
    expect(fs.readFileSync(path.join(dirty.clone, "a.txt"), "utf8")).toBe("local edit\n");

    const off = gitRepo("off");
    git(off.clone, "checkout", "--quiet", "-b", "feature");
    expect((await pullShared(off.clone, "main")).why).toMatch(/is on feature/);

    const div = gitRepo("div");
    div.push("b.txt", "2\n");
    fs.writeFileSync(path.join(div.clone, "c.txt"), "mine\n");
    git(div.clone, "add", "c.txt");
    git(div.clone, "commit", "--quiet", "-m", "local");
    const mine = git(div.clone, "rev-parse", "HEAD");
    expect((await pullShared(div.clone, "main")).why).toMatch(/can't fast-forward/);
    expect(git(div.clone, "rev-parse", "HEAD")).toBe(mine);
  });

  it("makes a worktree per repo in a session folder, removes them through their own checkouts, and keeps one with changes", async () => {
    const game = gitRepo("game");
    const content = gitRepo("content");
    const session = fs.mkdtempSync(path.join(os.tmpdir(), "ns-session-"));
    const wt = await addWorktree({ checkout: game.clone, dir: path.join(session, "game"), defaultBranch: "main", newBranch: "nightshift/1-x" });
    expect(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("nightshift/1-x");
    await addWorktree({ checkout: content.clone, dir: path.join(session, "content"), defaultBranch: "main" });
    const res = await removeSession(session);
    expect(res.removed).toBe(true);
    expect(res.worktrees.map((w) => [path.basename(w.dir), w.removed])).toEqual([
      ["content", true],
      ["game", true],
    ]);
    expect(fs.existsSync(session)).toBe(false);

    const kept = await addWorktree({ checkout: game.clone, dir: path.join(session, "game"), defaultBranch: "main" });
    fs.writeFileSync(path.join(kept.path, "a.txt"), "changed\n");
    expect((await removeWorktree(game.clone, kept.path)).removed).toBe(false);
    expect(fs.existsSync(path.join(kept.path, "a.txt"))).toBe(true);
    await expect(addWorktree({ checkout: game.clone, dir: path.join(session, "x"), defaultBranch: "main", newBranch: "--evil" })).rejects.toThrow(/unsafe/);
  });
});
