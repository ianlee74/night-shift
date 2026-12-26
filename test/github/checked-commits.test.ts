import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import github from "../../src/connectors/github.js";
import { closePrs } from "../../src/core/item-prs.js";
import { marksOf } from "../../src/core/step-errors.js";
import { createGitHub, RateLimitedError, setGitHubFactoryForTests } from "../../src/github/client.js";
import type { ConnectorImpl } from "../../src/sdk/index.js";
import { FakeGitHub } from "./fakes.js";

/** Approving, merging and deleting act only on the commit and the repo they were meant for; and the client reads lists to their end. */

const A = "o/app";
let f: FakeGitHub;
beforeEach(() => {
  f = new FakeGitHub("bot");
  setGitHubFactoryForTests(() => f.asGitHub());
});
afterEach(() => setGitHubFactoryForTests(null));

async function connector() {
  const whole = (github.configSchema!(z as never) as z.ZodType).parse({});
  const config = github.forPipeline!(whole, { repos: [{ repo: A, access: "merge" }], project: "Game" });
  return (await github.create({ id: "gh", name: "GitHub", config, secret: async () => undefined, log: () => {}, z: z as never })) as ConnectorImpl;
}
/** Input as the gateway passes it on: what a tool doesn't declare is dropped. */
async function call(c: ConnectorImpl, tool: string, input: unknown) {
  const t = (await c.tools()).find((x) => x.name === tool)!;
  return c.call(tool, (t.input!(z as never) as z.ZodType).parse(input)) as Promise<any>;
}
const HEAD = "a".repeat(40);
const LATER = "e".repeat(40);

describe("merging and deleting branches", () => {
  it("never deletes a branch here for a pull request that came from a fork", async () => {
    const c = await connector();
    f.addPR({ repo: A, number: 1, headRefName: "release", isCrossRepository: true });
    f.heads.set(`${A}@release`, HEAD);
    expect(await call(c, "merge_pr", { ref: `${A}#1` })).toMatchObject({ merged: true });
    expect(f.writes.filter((w) => w.startsWith("delete-branch"))).toEqual([]);
    f.addPR({ repo: A, number: 2, headRefName: "own" });
    await call(c, "merge_pr", { ref: `${A}#2` });
    expect(f.writes).toContain(`delete-branch ${A} own`);
  });

  it("keeps a branch that got commits after the merge or the check", async () => {
    const c = await connector();
    f.addPR({ repo: A, number: 1, headRefName: "own" });
    f.heads.set(`${A}@own`, LATER);
    await call(c, "merge_pr", { ref: `${A}#1` });
    expect(await call(c, "delete_branch", { repo: A, branch: "own", sha: HEAD })).toEqual({ repo: A, deleted: null, kept: "own", head: LATER });
    expect(f.writes.filter((w) => w.startsWith("delete-branch"))).toEqual([]);
    expect(await call(c, "delete_branch", { repo: A, branch: "own", sha: LATER })).toEqual({ repo: A, deleted: "own" });
    expect(f.writes).toContain(`delete-branch ${A} own`);
  });

  it("close-prs deletes the branch at the commit it closed, and says which it kept", async () => {
    const calls: unknown[] = [];
    const r = await closePrs({
      repos: [{ connector: "gh", repo: A, branch: "b", home: true }],
      deleteBranches: true,
      call: async (_c, tool, input) => (calls.push([tool, input]), tool === "find_pr" ? { ref: `${A}#1`, head: HEAD } : tool === "delete_branch" ? { deleted: null } : {}),
    });
    expect(calls).toContainEqual(["delete_branch", { repo: A, branch: "b", sha: HEAD }]);
    expect(r).toEqual({ closed: [`${A}#1`], deleted: [], kept: [`${A}@b`] });
  });

  it("approves and merges only the commit that was checked", async () => {
    const c = await connector();
    const reviews: unknown[] = [];
    setGitHubFactoryForTests(() => ({ ...f.asGitHub(), submitReview: async (_r, _n, o) => void reviews.push(o) }));
    const own = await connector();
    f.addPR({ repo: A, number: 1 });
    expect(await call(own, "approve_pr", { ref: `${A}#1`, sha: HEAD.slice(0, 7) })).toMatchObject({ approved: true, sha: HEAD });
    expect(reviews).toEqual([{ event: "APPROVE", sha: HEAD }]);
    for (const tool of ["approve_pr", "merge_pr"]) {
      const e = await call(c, tool, { ref: `${A}#1`, sha: LATER }).catch((x) => x);
      expect(e.message).toMatch(/new commits since eeeeeeeeeeee was checked/);
      expect(marksOf(e).retry).toBe(false);
      await expect(call(c, tool, { ref: `${A}#1`, sha: "a" })).rejects.toThrow(/isn't a commit/);
    }
    // An item from before the sample saved the head has none.
    expect(await call(c, "merge_pr", { ref: `${A}#1`, sha: "" })).toMatchObject({ merged: true });
  });
});

describe("search_issues", () => {
  it("stays in its repo, whatever the words say", async () => {
    const c = await connector();
    f.addIssue(A, 1, { title: "here" });
    f.addIssue("o/secret", 2, { title: "there" });
    expect((await call(c, "search_issues", { repo: A, query: "x" })).map((i: { ref: string }) => i.ref)).toEqual([`${A}#1`]);
    for (const q of ["repo:o/secret", "x OR (repo:o/secret)", "org:o x", "user:o", 'a) OR (b "']) await expect(call(c, "search_issues", { repo: A, query: q })).rejects.toThrow(/only|brackets/);
    // GitHub answering with another repo's issues all the same.
    setGitHubFactoryForTests(() => ({ ...f.asGitHub(), searchIssues: async () => Object.assign([...f.issues.values()], { complete: true }) }));
    expect((await call(await connector(), "search_issues", { repo: A, query: "x" })).map((i: { ref: string }) => i.ref)).toEqual([`${A}#1`]);
  });

  it("finds a renamed repo's issues", async () => {
    f.addIssue("o/renamed", 1, { title: "here" });
    setGitHubFactoryForTests(() => ({ ...f.asGitHub(), searchIssues: async () => Object.assign([...f.issues.values()], { complete: true }), repo: async () => ({ full_name: "o/renamed", default_branch: "main", private: false }) as never }));
    expect((await call(await connector(), "search_issues", { repo: A, query: "x" })).map((i: { ref: string }) => i.ref)).toEqual([`${A}#1`]);
  });
});

it("remove_label takes a label off whatever its case", async () => {
  const c = await connector();
  f.addIssue(A, 1, { labels: ["Bug"] });
  expect(await call(c, "remove_label", { ref: `${A}#1`, label: "bug" })).toMatchObject({ removed: "Bug" });
});

describe("the client", () => {
  const client = (answer: (body: { query: string; variables: Record<string, unknown> }, url: string) => { json: unknown; headers?: Record<string, string> }) =>
    createGitHub({
      apiBase: "https://gh.test",
      token: "t",
      now: () => 1_000_000,
      sleep: async () => {},
      fetch: (async (url: string, init: RequestInit) => {
        const a = answer(init.body ? JSON.parse(String(init.body)) : {}, url);
        return new Response(JSON.stringify(a.json), { status: 200, headers: a.headers });
      }) as unknown as typeof fetch,
    });
  const node = (n: number, fork: boolean) => ({ number: n, title: "t", body: "", url: "u", state: "OPEN", isDraft: false, author: { login: "x" }, labels: { nodes: [] }, isCrossRepository: fork, headRefName: "b", headRefOid: HEAD, baseRefName: "main", baseRefOid: HEAD, commits: { nodes: [] }, closingIssuesReferences: { nodes: [] } });

  it("waits out a GraphQL rate limit, which comes as a 200", async () => {
    let calls = 0;
    const gh = await client(() => (calls++, { json: { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] }, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "5000" } }));
    const e = await gh.findPR(A, "b").catch((x) => x);
    expect(e).toBeInstanceOf(RateLimitedError);
    expect(e.until.getTime()).toBe(5_000_000);
    await expect(gh.findPR(A, "b")).rejects.toBeInstanceOf(RateLimitedError);
    expect(calls).toBe(1);
  });

  it("finds the repo's own pull request behind any number from forks", async () => {
    const gh = await client(({ variables }) => ({
      json: { data: { repository: { pullRequests: variables.after ? { nodes: [node(99, false)], pageInfo: { hasNextPage: false, endCursor: null } } : { nodes: Array.from({ length: 20 }, (_, i) => node(i + 1, true)), pageInfo: { hasNextPage: true, endCursor: "c" } } } } },
    }));
    expect((await gh.findPR(A, "b"))?.number).toBe(99);
  });

  it("reads every page of a commit's checks", async () => {
    const run = (name: string, conclusion: string) => ({ __typename: "CheckRun", name, status: "COMPLETED", conclusion });
    const gh = await client(({ variables }) => ({
      json: { data: { repository: { object: { oid: HEAD, statusCheckRollup: { state: "FAILURE", contexts: variables.after ? { nodes: [run("last", "FAILURE")], pageInfo: { hasNextPage: false, endCursor: null } } : { nodes: [run("first", "SUCCESS")], pageInfo: { hasNextPage: true, endCursor: "c" } } } } } } },
    }));
    expect((await gh.commitChecks(A, "main")).checks.map((c) => c.name)).toEqual(["first", "last"]);
  });

  it("asks for a permission each time, and reads a custom role by what it comes to", async () => {
    let role: Record<string, string> = { permission: "write", role_name: "release-manager" };
    const gh = await client(() => ({ json: role }));
    expect(await gh.permission(A, "ann")).toBe("write");
    role = { permission: "read", role_name: "read" };
    expect(await gh.permission(A, "ann")).toBe("read");
  });

  it("lists every edit and rename since a time, and says when it can't", async () => {
    let total = 2;
    const at = (s: number) => new Date(s * 1000).toISOString();
    const gh = await client(() => ({
      json: {
        data: {
          repository: {
            issueOrPullRequest: {
              lastEditedAt: at(10),
              editor: { login: "ann" },
              userContentEdits: { totalCount: total, nodes: [{ editedAt: at(10), editor: { login: "ann" } }, { editedAt: at(5), editor: null }] },
              timelineItems: { nodes: [{ createdAt: at(12), actor: { login: "rando" } }] },
            },
          },
        },
      },
    }));
    expect(await gh.editsSince(A, 1, 7000)).toEqual([{ at: at(10), by: "ann" }, { at: at(12), by: "rando" }]);
    expect(await gh.lastEdit(A, 1)).toEqual({ editedAt: at(12), editor: "rando" });
    total = 150;
    await expect(gh.editsSince(A, 1, 7000)).rejects.toThrow(/too many times/);
  });
});
