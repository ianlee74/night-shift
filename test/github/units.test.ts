import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createGitHub, RateLimitedError } from "../../src/github/client.js";
import { branchFor, fullRef, gateFailures, mergeSubject, parseRef } from "../../src/github/pr.js";
import { addWorktree, removeWorktree, repoDirName, safeBranch } from "../../src/github/worktrees.js";
import { makePR } from "./fakes.js";

/**
 * The GitHub helpers ported from Night Shift 1, with their tests ported too
 * (pure, ratelimit, worktrees).
 */

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const R = "o/game";

describe("pull request helpers", () => {
  it("gate lists every failure, and leaves checks to GitHub", () => {
    const pr = makePR({ repo: R, number: 1, isDraft: true, checks: "FAILURE", mergeStateStatus: "BLOCKED", baseRefName: "dev" });
    expect(gateFailures(pr, { defaultBranch: "main" })).toEqual(["draft", "state=BLOCKED", "base is dev"]);
    expect(gateFailures(makePR({ repo: R, number: 5, mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" }), { defaultBranch: "main" })).toEqual(["mergeable=CONFLICTING", "state=DIRTY"]);
    expect(gateFailures(makePR({ repo: R, number: 2, checks: "FAILURE" }), { defaultBranch: "main" })).toEqual([]);
    expect(gateFailures(makePR({ repo: R, number: 3, mergeStateStatus: "HAS_HOOKS" }), { defaultBranch: "main" })).toEqual([]);
    expect(gateFailures(makePR({ repo: R, number: 4, mergeStateStatus: "UNSTABLE" }), { defaultBranch: "main" })).toEqual(["state=UNSTABLE"]);
  });

  it("builds the merge subject", () => {
    expect(mergeSubject(makePR({ repo: R, number: 9, headRefName: "claude/x" }))).toBe("Merge pull request #9 from o/claude/x");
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

  it("makes branch names and folder names, and refuses unsafe branches", () => {
    expect(branchFor("nightshift/", 12, "Fix the crash: on start!")).toBe("nightshift/12-fix-the-crash-on-start");
    expect(safeBranch("nightshift/12-x")).toBe(true);
    expect(safeBranch("-x")).toBe(false);
    expect(safeBranch("a..b")).toBe(false);
    expect(safeBranch("a b")).toBe(false);
    expect(repoDirName("o/game-content")).toBe("game-content");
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

describe("GitHub releases", () => {
  const release = {
    id: 1, tag_name: "v1", name: null, body: null, html_url: "https://gh.test/v1", published_at: "2026-01-01T00:00:00Z",
    draft: false, prerelease: false, author: { login: "maintainer" },
    assets: [{ name: "app.zip", browser_download_url: "https://gh.test/app.zip", size: 123 }],
  };

  it("filters drafts and prereleases across pages and sorts by publication", async () => {
    const { gh } = client((url) => json(url.endsWith("&page=1")
      ? Array(100).fill({ ...release, draft: true })
      : [release, { ...release, id: 2, prerelease: true, published_at: "2026-02-01T00:00:00Z" }, { ...release, published_at: null }]));
    expect((await (await gh).listReleases(R, false)).map((r) => r.id)).toEqual([1]);
    expect((await (await gh).listReleases(R, true)).map((r) => r.id)).toEqual([2, 1]);
  });

  it("queries latest or an encoded tag and maps notes and downloads", async () => {
    const { gh, seen } = client(() => json(release));
    const g = await gh;
    expect(await g.getRelease(R)).toMatchObject({ title: "v1", body: "", assets: [{ name: "app.zip", url: "https://gh.test/app.zip", size: 123 }] });
    await g.getRelease(R, "build/v1+2");
    expect(seen.map((s) => s.url)).toEqual(["https://gh.test/repos/o/game/releases/latest", "https://gh.test/repos/o/game/releases/tags/build%2Fv1%2B2"]);
  });
});

describe("GitHub search", () => {
  it("uses GitHub's advanced search only for a query with AND, OR, NOT or brackets", async () => {
    const { gh, seen } = client(() => json({ items: [], total_count: 0 }));
    const g = await gh;
    await g.searchIssues("repo:o/game is:issue label:x");
    await g.searchIssues("repo:o/game is:issue (no:assignee OR assignee:@me)");
    expect(seen[0]!.url).not.toContain("advanced_search");
    expect(seen[1]!.url).toContain("&advanced_search=true&q=");
  });
});

describe("GitHub errors", () => {
  it("say the reason a 422 gives in its errors, and a pull request from a branch with no commits isn't worth retrying", async () => {
    const { gh } = client(() => json({ message: "Validation Failed", errors: [{ resource: "PullRequest", code: "custom", message: "No commits between main and ns/1-fix" }] }, 422));
    const e = await (await gh).createPR(R, { head: "ns/1-fix", base: "main", title: "Fix", body: "" }).catch((x) => x);
    expect(e.message).toBe("There's nothing to open a pull request for: ns/1-fix has no commits that main doesn't have (GitHub 422 for POST /repos/o/game/pulls: Validation Failed (No commits between main and ns/1-fix))");
    expect(e.retry).toBe(false);
  });

  it("keep other 422s retryable, naming the field and code when there's no message", async () => {
    const { gh } = client(() => json({ message: "Validation Failed", errors: [{ resource: "PullRequest", field: "head", code: "invalid" }] }, 422));
    const e = await (await gh).createPR(R, { head: "ns/1-fix", base: "main", title: "Fix", body: "" }).catch((x) => x);
    expect(e.message).toBe("GitHub 422 for POST /repos/o/game/pulls: Validation Failed (head invalid)");
    expect(e.retry).toBeUndefined();
  });
});

describe("GitHub client limits", () => {
  it("runs search calls one at a time", async () => {
    let active = 0;
    let most = 0;
    const { gh } = client(async () => {
      active++;
      most = Math.max(most, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return json({ total_count: 0, items: [] });
    });
    const g = await gh;
    await Promise.all([g.searchIssues("a", "o/r"), g.searchIssues("b", "o/r"), g.searchIssues("c", "o/r"), g.searchIssues("d", "o/r")]);
    expect(most).toBe(1);
  });

  it("says a search is complete only when every match came back and GitHub didn't time out", async () => {
    const item = (n: number) => ({ number: n, title: "A", state: "open", created_at: "2026-01-01", closed_at: null, labels: [], assignees: [], html_url: "u" });
    const page = (n: number, total: number, extra: Record<string, unknown> = {}) => json({ total_count: total, items: Array.from({ length: n }, (_, i) => item(i + 1)), ...extra });
    let reply = () => page(2, 2);
    const { gh } = client(() => reply());
    const g = await gh;
    expect((await g.searchIssues("x", "o/r")).complete).toBe(true);
    reply = () => page(2, 2, { incomplete_results: true });
    expect((await g.searchIssues("x", "o/r")).complete).toBe(false);
    reply = () => page(100, 450);
    const capped = await g.searchIssues("x", "o/r");
    expect(capped).toHaveLength(300);
    expect(capped.complete).toBe(false);
  });

  it("links issues through the sub-issue, dependency and related APIs, the right way round", async () => {
    const issue = (n: number) => ({ id: n * 100, node_id: `I_${n}`, number: n, title: `T${n}`, state: "open", created_at: "x", closed_at: null, labels: [], assignees: [], html_url: `u${n}`, repository_url: "https://api.github.com/repos/o/r" });
    const { gh, seen } = client((url, init) => {
      if (url.endsWith("/graphql"))
        return String(init.body).includes("mutation") ? json({ data: {} }) : json({ data: { repository: { issue: { duplicateOf: null, relatesTo: { nodes: [{ number: 8, title: "T8", state: "CLOSED", url: "u8", repository: { nameWithOwner: "o/x" } }] } } } } });
      if (init.method && init.method !== "GET") return json({});
      if (url.endsWith("/parent")) return json({ message: "No parent issue found" }, 404);
      if (url.includes("/blocked_by")) return json([issue(2)]);
      if (url.includes("/blocking")) return json([]);
      if (url.includes("/sub_issues")) return json([issue(6)]);
      return json(issue(Number(/issues\/(\d+)$/.exec(url)![1])));
    });
    const g = await gh;
    expect((await g.issueLinks("o/r", 1)).map((l) => [l.relation, `${l.repo}#${l.number}`, l.state])).toEqual([
      ["blocked_by", "o/r#2", "open"],
      ["child", "o/r#6", "open"],
      ["related", "o/x#8", "closed"],
    ]);
    const before = seen.length;
    await g.issueLinks("o/r", 1, "blocked_by");
    expect(seen.length).toBe(before + 1);

    const last = () => {
      const { url, init } = seen.at(-1)!;
      return [init.method, url.replace(/^https:\/\/[^/]+/, ""), init.body ? JSON.parse(String(init.body)) : undefined];
    };
    const [one, two] = [{ repo: "o/r", number: 1 }, { repo: "o/x", number: 2 }];
    await g.linkIssues("blocked_by", one, two);
    expect(last()).toEqual(["POST", "/repos/o/r/issues/1/dependencies/blocked_by", { issue_id: 200 }]);
    await g.unlinkIssues("blocked_by", one, two);
    expect(last()).toEqual(["DELETE", "/repos/o/r/issues/1/dependencies/blocked_by/200", undefined]);
    await g.linkIssues("parent", one, two, true);
    expect(last()).toEqual(["POST", "/repos/o/x/issues/2/sub_issues", { sub_issue_id: 100, replace_parent: true }]);
    await g.unlinkIssues("parent", one, two);
    expect(last()).toEqual(["DELETE", "/repos/o/x/issues/2/sub_issue", { sub_issue_id: 100 }]);
    await g.linkIssues("related", one, two);
    expect((last()[2] as any).variables).toEqual({ a: "I_1", b: "I_2" });
  });

  it("lists a repo's enabled issue types (a user's repos too) and sets one by name", async () => {
    const { gh, seen } = client((url, init) => {
      if (url.includes("/repos/me/r/issue-types") || url.includes("/repos/acme/r/issue-types"))
        return json([
          { id: 1, name: "Task", description: "Work", is_enabled: true },
          { id: 2, name: "Bug", description: null, is_enabled: true },
          { id: 3, name: "Old", description: "", is_enabled: false },
        ]);
      if (url.includes("/issue-types")) return json({ message: "Not Found" }, 404);
      if (url.includes("/repos/me/r/") || url.includes("/repos/none/r/")) return json({ message: "Validation Failed" }, 422);
      const type = (JSON.parse(String(init.body)) as { type: string | null }).type;
      return json({ number: 5, title: "A", state: "open", created_at: "x", closed_at: null, labels: [], assignees: [], html_url: "u", type: type ? { id: 2, name: type } : null });
    });
    const g = await gh;
    expect(await g.listIssueTypes("acme/r")).toEqual([
      { name: "Task", description: "Work" },
      { name: "Bug", description: "" },
    ]);
    expect(await g.listIssueTypes("me/r")).toHaveLength(2);
    expect(await g.listIssueTypes("none/r")).toEqual([]);
    expect((await g.setIssueType("acme/r", 5, "Bug")).type).toBe("Bug");
    expect(seen.at(-1)!.init.method).toBe("PATCH");
    expect(JSON.parse(String(seen.at(-1)!.init.body))).toEqual({ type: "Bug" });
    expect((await g.setIssueType("acme/r", 5, null)).type).toBeNull();
    await expect(g.setIssueType("me/r", 5, "enhancement")).rejects.toThrow(/me\/r has no "enhancement" issue type: it accepts Task, Bug/);
    await expect(g.setIssueType("none/r", 5, "Bug")).rejects.toThrow(/none\/r has no "Bug" issue type: it has no issue types, so use labels/);
  });

  it("marks minimized comments, and minimizes one by its node id", async () => {
    const posted: { url: string; body: unknown }[] = [];
    const { gh } = client((url, init) => {
      if (url.includes("/graphql")) {
        const body = JSON.parse(String(init.body)) as { query: string; variables: unknown };
        posted.push({ url, body: body.variables });
        if (body.query.includes("minimizeComment")) return json({ data: { minimizeComment: { minimizedComment: { isMinimized: true } } } });
        return json({ data: { repository: { issueOrPullRequest: { comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ databaseId: 1, isMinimized: true }, { databaseId: 2, isMinimized: false }] } } } } });
      }
      if (url.includes("/issues/comments/7")) return json({ id: 7, node_id: "IC_seven" });
      if (url.includes("/issues/comments/8")) return json({ message: "Not Found" }, 404);
      return json([
        { id: 1, body: "old", created_at: "a", updated_at: "a", user: { login: "bot[bot]" } },
        { id: 2, body: "new", created_at: "b", updated_at: "b", user: { login: "me" } },
      ]);
    });
    const g = await gh;
    expect((await g.listComments("o/r", 3)).map((c) => [c.id, c.user, c.minimized])).toEqual([
      [1, "bot[bot]", true],
      [2, "me", false],
    ]);
    expect(await g.minimizeComment("o/r", 7)).toBe(true);
    expect(posted.at(-1)!.body).toEqual({ id: "IC_seven" });
    expect(await g.minimizeComment("o/r", 8)).toBe(false);
  });

  it("pauses a bucket on a secondary rate limit and fails fast until it lifts", async () => {
    let n = 0;
    const { gh, seen, clock } = client((url) => {
      n++;
      if (url.includes("/search/") && n === 1) return json({ message: "You have exceeded a secondary rate limit." }, 403, { "retry-after": "90" });
      return json(url.includes("/search/") ? { total_count: 1, items: [{ number: 7, title: "A", state: "open", created_at: "2026-01-01", closed_at: null, labels: [], assignees: [], html_url: "u" }] } : { login: "me" });
    });
    const g = await gh;
    await expect(g.searchIssues("x", "o/r")).rejects.toBeInstanceOf(RateLimitedError);
    await expect(g.searchIssues("x", "o/r")).rejects.toThrow(/search calls paused/);
    expect(seen.length).toBe(1);
    expect(await g.viewerLogin()).toBe("me");
    expect(g.blockedUntil!()).toBeNull();
    clock.t += 91_000;
    expect((await g.searchIssues("x", "o/r")).map((i) => `${i.repo}#${i.number}`)).toEqual(["o/r#7"]);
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

describe("worktrees", () => {
  it("makes a worktree per repo in a session folder, removes them through their own checkouts, and keeps one with changes", async () => {
    const game = gitRepo("game");
    const content = gitRepo("content");
    const session = fs.mkdtempSync(path.join(os.tmpdir(), "ns-session-"));
    const wt = await addWorktree({ checkout: game.clone, dir: path.join(session, "game"), defaultBranch: "main", newBranch: "nightshift/1-x" });
    expect(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("nightshift/1-x");
    const other = await addWorktree({ checkout: content.clone, dir: path.join(session, "content"), defaultBranch: "main" });
    expect(git(other.path, "rev-parse", "HEAD")).toBe(git(content.clone, "rev-parse", "origin/main"));
    expect(await removeWorktree(game.clone, wt.path)).toEqual({ removed: true });
    expect(await removeWorktree(content.clone, other.path)).toEqual({ removed: true });
    expect(fs.existsSync(wt.path)).toBe(false);
    expect(fs.existsSync(other.path)).toBe(false);
    expect(git(game.clone, "worktree", "list").split("\n")).toHaveLength(1);
    // A folder already gone is pruned, not an error.
    expect(await removeWorktree(game.clone, path.join(session, "gone"))).toEqual({ removed: true });

    const kept = await addWorktree({ checkout: game.clone, dir: path.join(session, "game"), defaultBranch: "main" });
    fs.writeFileSync(path.join(kept.path, "a.txt"), "changed\n");
    expect((await removeWorktree(game.clone, kept.path)).removed).toBe(false);
    expect(fs.existsSync(path.join(kept.path, "a.txt"))).toBe(true);
    await expect(addWorktree({ checkout: game.clone, dir: path.join(session, "x"), defaultBranch: "main", newBranch: "--evil" })).rejects.toThrow(/unsafe/);
  });
});
