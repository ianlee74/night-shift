import { describe, expect, it } from "vitest";
import type { PRSummary } from "../src/codehost/tools.js";
import { ProjectConfig } from "../src/core/config.js";
import { NO_CHECKS_MIN, nextPr, openPrs, watchPrs, workRepos, type Seen } from "../src/core/item-prs.js";

const pr = (repo: string, o: Partial<Seen> = {}): Seen => ({
  ref: `${repo}#1`, number: 1, title: "t", state: "OPEN", draft: false, author: "a", branch: "b", base: "main", head: "h", mergeable: "MERGEABLE", mergeState: "CLEAN", checks: "SUCCESS",
  reviewDecision: null, labels: [], closingIssues: [], fromFork: false, url: `https://x/${repo}/1`, autoMerge: false, mergeCommit: null, repo, home: repo === "o/home", passed: true, ...o,
});
const pick = (...prs: Seen[]) => {
  const r = nextPr(prs);
  return [r.pr.repo, r.ready];
};

describe("which pull request to act on", () => {
  it("merges the others first, and the home one last", () => {
    expect(pick(pr("o/a"), pr("o/home"))).toEqual(["o/a", true]);
    expect(pick(pr("o/a", { state: "MERGED" }), pr("o/home"))).toEqual(["o/home", true]);
    expect(pick(pr("o/a", { state: "MERGED" }), pr("o/home", { state: "MERGED" }))).toEqual(["o/home", false]);
  });

  it("merges none while one needs something or is still being checked", () => {
    for (const o of [{ mergeable: "CONFLICTING" }, { checks: "FAILURE", passed: false }, { mergeState: "BEHIND" }, { draft: true }, { checks: "PENDING", passed: false }, { mergeable: "UNKNOWN" }] as Partial<Seen>[])
      expect(pick(pr("o/a"), pr("o/home", o)), JSON.stringify(o)).toEqual(["o/home", false]);
    // One that needs a fix comes before one that only waits.
    expect(pick(pr("o/a", { checks: "PENDING", passed: false }), pr("o/home", { mergeable: "CONFLICTING" }))).toEqual(["o/home", false]);
  });

  it("waits for one GitHub is merging by itself, before the next", () => {
    expect(pick(pr("o/a", { autoMerge: true }), pr("o/home"))).toEqual(["o/a", false]);
  });

  it("reports one closed without merging while others are open or in already, and the home one when all were closed", () => {
    expect(pick(pr("o/a", { state: "CLOSED" }), pr("o/home"))).toEqual(["o/a", false]);
    expect(pick(pr("o/a"), pr("o/home", { state: "CLOSED" }))).toEqual(["o/home", false]);
    expect(pick(pr("o/a", { state: "CLOSED" }), pr("o/home", { state: "MERGED" }))).toEqual(["o/a", false]);
    expect(pick(pr("o/a", { state: "MERGED" }), pr("o/home", { state: "CLOSED" }))).toEqual(["o/home", false]);
    expect(pick(pr("o/a", { state: "CLOSED" }), pr("o/home", { state: "CLOSED" }))).toEqual(["o/home", false]);
    // Merged by hand first: the rest is still followed.
    expect(pick(pr("o/a"), pr("o/home", { state: "MERGED" }))).toEqual(["o/a", true]);
  });
});

describe("following them", () => {
  const project = ProjectConfig.parse({ id: "p", name: "P", workspace: { repos: ["home", "a", "seen"].map((n) => ({ connector: "g", repo: `o/${n}`, access: n === "seen" ? "read" : "merge" })) } });
  const repos = workRepos(project, { connector: "g", repo: "o/home" }, "sdlc/issue-1");

  it("looks only where steps may open pull requests, under the other repos' branch name", () => {
    expect(repos.map((r) => [r.repo, r.branch])).toEqual([["o/a", "sdlc/issue-1-home"], ["o/home", "sdlc/issue-1"]]);
  });

  const host = (prs: Record<string, Partial<PRSummary> | null>) => async (_c: string, tool: string, input: any) => {
    const repo = tool === "find_pr" ? input.repo : String(input.ref).split("#")[0];
    const { home: _h, passed: _p, ...p } = pr(repo, prs[repo] ?? {});
    return tool === "find_pr" && (!prs[repo] || p.state !== "OPEN") ? null : p;
  };

  it("remembers one after it merges, and passes over a fork's", async () => {
    const one = await watchPrs({ repos, find: true, now: 0, call: host({ "o/a": {}, "o/home": {} }) });
    expect(one.result).toMatchObject({ repo: "o/a", ready: true, count: 2, left: 2 });
    const two = await watchPrs({ repos, find: true, now: 1, state: one.state, call: host({ "o/a": { state: "MERGED" }, "o/home": {} }) });
    expect(two.result).toMatchObject({ repo: "o/home", ready: true, left: 1, merged: ["o/a#1"], progress: "Already merged: o/a#1. Still open: o/home#1." });
    const half = await watchPrs({ repos, find: true, now: 2, state: two.state, call: host({ "o/a": { state: "MERGED" }, "o/home": { state: "CLOSED" } }) });
    expect(half.result).toMatchObject({ repo: "o/home", state: "CLOSED", partial: true, left: 0, progress: "Already merged: o/a#1. Closed without merging: o/home#1." });
    const fork = await watchPrs({ repos, find: true, now: 0, call: host({ "o/a": { fromFork: true }, "o/home": {} }) });
    expect(fork.result).toMatchObject({ repo: "o/home", count: 1, progress: "" });
  });

  it("takes a commit with no checks as passing only after a while", async () => {
    const call = host({ "o/home": { checks: null } });
    const one = await watchPrs({ repos, find: true, now: 0, call });
    expect(one.result.ready).toBe(false);
    expect((await watchPrs({ repos, find: true, now: (NO_CHECKS_MIN - 1) * 60_000, state: one.state, call })).result.ready).toBe(false);
    expect((await watchPrs({ repos, find: true, now: NO_CHECKS_MIN * 60_000, state: one.state, call })).result.ready).toBe(true);
    // A new commit starts the wait again.
    expect((await watchPrs({ repos, find: true, now: NO_CHECKS_MIN * 60_000, state: one.state, call: host({ "o/home": { checks: null, head: "new" } }) })).result.ready).toBe(false);
  });
});

describe("opening them", () => {
  const changed = ["o/home", "o/a"].map((repo) => ({ connector: "g", repo, branch: "b", base: "main" }));
  const open = async (existing: string[], autoMerge = false, mayMerge = true) => {
    const calls: [string, any][] = [];
    const logs: string[] = [];
    const prs = await openPrs({
      changed, title: "T", body: "B", draft: false, closes: "o/home#9", mayMerge: () => mayMerge, opened: async () => {}, log: (x) => logs.push(x),
      call: async (_c, tool, input: any) => {
        calls.push([tool, input]);
        return tool === "get_pr" ? { autoMerge } : { ref: `${input.repo}#1`, url: `u/${input.repo}`, existing: existing.includes(input.repo) };
      },
    });
    return { calls, logs, prs };
  };

  it("opens the home one last, and only that one closes the issue", async () => {
    const { calls } = await open([]);
    expect(calls.map(([t, i]) => [t, i.repo])).toEqual([["create_pr", "o/a"], ["create_pr", "o/home"]]);
    expect(calls[0]![1].body).toMatch(/goes with o\/home\.\n\nPart of o\/home#9$/);
    expect(calls[1]![1].body).toMatch(/goes with o\/a#1, and merges last\.\n\nCloses o\/home#9$/);
  });

  it("turns auto-merge off on one that was the only one before, or says it can't", async () => {
    expect((await open(["o/home"], true)).calls.map(([t]) => t)).toEqual(["create_pr", "create_pr", "mark_pr_ready", "get_pr", "disable_auto_merge"]);
    const no = await open(["o/home"], true, false);
    expect(no.calls.map(([t]) => t)).not.toContain("disable_auto_merge");
    expect(no.logs.join()).toMatch(/may merge before the others/);
  });
});
