import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AppSettingsSchema } from "../src/appSettings.js";
import { overviewRefresher } from "../src/daemon.js";
import { createGitHub, RateLimitedError } from "../src/github.js";
import { NightShift } from "../src/nightShift.js";
import { buildOverview, type Overview } from "../src/overview.js";
import { Store } from "../src/store.js";
import { FakeGitHub, FakeRunner, makePR } from "./fakes.js";

process.env.NIGHTSHIFT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ap-home-"));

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
    expect(seen.length).toBe(1); // the second call never reached GitHub
    expect(await g.viewerLogin()).toBe("me"); // core calls carry on
    expect(g.blockedUntil!()).toBeNull(); // only search is paused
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
});

const ROOT = "o/game";
function overviewSetup() {
  const f = new FakeGitHub("me");
  const cfgPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ov-")), "project.yaml");
  fs.writeFileSync(
    cfgPath,
    `version: 1\nname: T\nrepos:\n  - { repo: ${ROOT}, short: game, default: true }\n  - { repo: o/content, short: content }\nlabels: { needs_triage: needs-triage, ready: "AI READY", question: question }\n`,
  );
  const settings = AppSettingsSchema.parse({ projects: [{ repo: ROOT, checkout: os.tmpdir(), config_override: cfgPath }] });
  return { f, settings };
}

describe("overview", () => {
  it("makes no search calls for label queues and counts from the listings", async () => {
    const { f, settings } = overviewSetup();
    f.addIssue(ROOT, 1, { labels: ["needs-triage"] });
    f.addIssue(ROOT, 2, { labels: ["needs-triage"], assignees: ["x"] });
    f.addIssue("o/content", 3, { labels: ["AI READY"] });
    f.addIssue(ROOT, 4, { labels: ["AI READY"], assignees: ["y"] });
    f.addIssue(ROOT, 5, { labels: ["AI READY"] });
    f.addIssue("o/content", 6, { labels: ["question"] });
    f.prs.push(makePR({ repo: ROOT, number: 50, author: "me" }), makePR({ repo: "o/content", number: 51, author: "other" }));
    const ov = await buildOverview(settings, f.asGitHub(), "me");
    expect(f.calls.filter((c) => c.startsWith("search"))).toEqual([]);
    const p = ov.projects[0]!;
    expect(p.error).toBeUndefined();
    const card = (j: string) => p.jobs.find((x) => x.job === j)!;
    expect([card("triage").waiting, card("triage").inProgress]).toEqual([1, 1]);
    expect([card("implementation").waiting, card("implementation").inProgress]).toEqual([2, 1]);
    expect(card("pull_requests").waiting).toBe(1);
    expect(p.needsYou).toBe(1);
    expect(p.queues.implementation.map((q) => q.short)).toEqual(["content#3", "game#4", "game#5"]);
  });

  it("refreshes at most once per gap and keeps the last snapshot on a rate limit", async () => {
    const clock = { t: 0 };
    let builds = 0;
    let fail = false;
    let held: Overview | null = null;
    const errors: string[] = [];
    const refresh = overviewRefresher({
      build: async () => {
        builds++;
        if (fail) throw new RateLimitedError("limited", "core", new Date(99_000));
        return { refreshedAt: `t${clock.t}`, projects: [] };
      },
      get: () => held,
      set: (o) => {
        held = o;
      },
      onError: (e) => errors.push(e.message),
      now: () => clock.t,
    });
    await refresh();
    await refresh();
    clock.t += 10_000;
    await refresh();
    expect(builds).toBe(1);
    clock.t += 6_000;
    fail = true;
    await refresh();
    expect(builds).toBe(2);
    expect(held!.refreshedAt).toBe("t0");
    expect(held!.rateLimitedUntil).toBe(new Date(99_000).toISOString());
    expect(errors).toEqual(["limited"]);
    clock.t += 15_000;
    fail = false;
    await refresh();
    expect(held!.rateLimitedUntil).toBeUndefined();
  });
});

describe("scheduler", () => {
  it("skips a tick while GitHub has us rate-limited", async () => {
    const f = new FakeGitHub("me");
    f.blocked = new Date(Date.now() + 60_000);
    const store = new Store(":memory:");
    const ns = new NightShift({ store, gh: f.asGitHub(), runner: new FakeRunner(), instance: "me@pc", login: "me", log: () => {}, skipAuthCheck: true });
    await ns.tick({ force: true });
    await ns.tick({ force: true });
    expect(f.calls).toEqual([]);
    expect(store.recentEvents(10).filter((e) => /rate limit/.test(e.message))).toHaveLength(1);
  });
});

describe("cooldown escalation", () => {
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
});

describe("open PRs across repos", () => {
  const pr = (n: number, extra: Record<string, unknown> = {}) => ({
    number: n, title: `PR ${n}`, body: "", state: "OPEN", isDraft: false, isCrossRepository: false,
    baseRefName: "main", headRefName: `b${n}`, headRefOid: "a", baseRefOid: "b", mergeable: "MERGEABLE",
    mergeStateStatus: "CLEAN", createdAt: "2026-01-01", mergedAt: null, url: `u${n}`, mergeCommit: null,
    author: { login: "me" }, labels: { nodes: [] }, closingIssuesReferences: { nodes: [] }, commits: { nodes: [] }, ...extra,
  });
  const comment = (id: number, login: string, type = "User") => ({ fullDatabaseId: String(id), body: `c${id}`, createdAt: "t", updatedAt: "t", author: { login, __typename: type } });

  it("asks for every repo in one query and pages only the repos that need it", async () => {
    const queries: { query: string; variables: Record<string, unknown> }[] = [];
    const { gh } = client((_url, init) => {
      const q = JSON.parse(String(init.body)) as { query: string; variables: Record<string, unknown> };
      queries.push(q);
      if (queries.length === 1) {
        return json({ data: {
          r0: { pullRequests: { nodes: [pr(1)], pageInfo: { hasNextPage: true, endCursor: "X" } } },
          r1: { pullRequests: { nodes: [pr(2, { comments: { totalCount: 2, nodes: [comment(10, "alice"), comment(11, "github-actions", "Bot")] } })], pageInfo: { hasNextPage: false, endCursor: "" } } },
        } });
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
    expect(prs.find((p) => p.number === 3)!.comments).toBeUndefined(); // too many: read through REST
    expect(await g.listOpenPRsIn([])).toEqual([]);
  });
});
