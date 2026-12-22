import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import github from "../../src/connectors/github.js";
import { SharedStore } from "../../src/core/shared-calls.js";
import { GitHubError, setGitHubFactoryForTests, type GitHub, type SearchResult } from "../../src/github/client.js";
import type { ConnectorImpl, IntakeItem } from "../../src/sdk/index.js";
import { FakeGitHub } from "./fakes.js";
import { mergedQueries, REPOS_PER_SEARCH } from "../../src/github/search-merge.js";

/** Several pipelines' instances of one connection share their GitHub calls, and each keeps to its own repos. */

let f: FakeGitHub;
let store: SharedStore;
let override: ((query: string, repo?: string) => Promise<SearchResult>) | null;

beforeEach(() => {
  f = new FakeGitHub("bot");
  store = new SharedStore(undefined, 5);
  override = null;
  setGitHubFactoryForTests(() => {
    const g = f.asGitHub();
    return new Proxy(g, { get: (t, k) => (k === "searchIssues" && override ? (q: string, r?: string) => override!(q, r) : (t as never)[k]) });
  });
});
afterEach(() => {
  setGitHubFactoryForTests(null);
  vi.useRealTimers();
});

/** One pipeline's instance: a project with these repos, on the shared store (or none, with `store: null`). */
async function instance(repos: string[], o: { store?: SharedStore | null } = {}) {
  const whole = (github.configSchema!(z as never) as z.ZodType).parse({});
  const parsed = github.forPipeline!(whole, { repos: repos.map((repo) => ({ repo, access: "merge" })), project: "P" });
  const shared = o.store === undefined ? store : (o.store ?? undefined);
  const logs: string[] = [];
  const impl = (await github.create({ id: "gh", name: "GitHub", config: parsed, secret: async () => undefined, log: (m) => logs.push(m), z: z as never, ...(shared ? { shared } : {}) })) as ConnectorImpl;
  return { impl, logs, poll: (q: unknown) => impl.intake!.poll(q, null) };
}
const refs = (r: { items: IntakeItem[] }) => r.items.map((i) => i.ref);
const calls = (name: string) => f.calls.filter((c) => c === name).length;

describe("shared GitHub searches", () => {
  it("makes one search over the union of repos for pipelines in different projects, and gives each only its own", async () => {
    const a = await instance(["o/a", "o/b"]);
    const b = await instance(["o/b", "o/c"]);
    for (const r of ["o/a", "o/b", "o/c", "o/d"]) f.addIssue(r, r.charCodeAt(2) - 96, { labels: ["ai-ready"] });
    const [ra, rb] = await Promise.all([a.poll({ search: "label:ai-ready" }), b.poll({ search: "label:ai-ready" })]);
    expect(f.searches).toHaveLength(1);
    expect(f.searches[0]!.split(" ").sort()).toEqual(["is:issue", "is:open", "label:ai-ready", "repo:o/a", "repo:o/b", "repo:o/c"]);
    expect(refs(ra)).toEqual(["o/a#1", "o/b#2"]);
    expect(refs(rb)).toEqual(["o/b#2", "o/c#3"]);
    expect(ra.complete && rb.complete).toBe(true);
  });

  it("never gives an instance another project's item, even when the batch returned it", async () => {
    const a = await instance(["o/a", "o/b"]);
    const b = await instance(["o/b", "o/c"]);
    f.addIssue("o/a", 1, { labels: ["x"] });
    f.addIssue("o/c", 3, { labels: ["x"] });
    const [ra, rb] = await Promise.all([a.poll({ search: "label:x" }), b.poll({ search: "label:x" })]);
    expect(refs(ra)).toEqual(["o/a#1"]);
    expect(refs(rb)).toEqual(["o/c#3"]);
    // A scoped search naming another project's repo is still refused before any call.
    f.searches.length = 0;
    await expect(a.poll({ search: "repo:o/c label:x" })).rejects.toThrow(/isn't in the project/);
    expect(f.searches).toEqual([]);
  });

  it("keeps refs as the project spells the repo, though GitHub says it another way", async () => {
    const a = await instance(["IanLee74/Night-Shift", "o/lib"]);
    f.addIssue("ianlee74/night-shift", 1, { labels: ["x"] });
    const r = await a.poll({ search: "label:x" });
    expect(refs(r)).toEqual(["IanLee74/Night-Shift#1"]);
    expect(r.items[0]!.data).toMatchObject({ repo: "IanLee74/Night-Shift" });
  });

  it("searches repo by repo again when a result is from a repo nobody asked for, losing nothing", async () => {
    const a = await instance(["o/a", "o/b"]);
    f.addIssue("o/a", 1, { labels: ["x"] });
    f.addIssue("o/b", 2, { labels: ["x"] });
    const real = f.asGitHub().searchIssues;
    override = async (q, r) => {
      const found = await real(q, r);
      if (!r) return Object.assign([...found, { ...found[0]!, repo: "o/renamed", number: 9 }], { complete: true });
      return found;
    };
    const res = await a.poll({ search: "label:x" });
    expect(refs(res)).toEqual(["o/a#1", "o/b#2"]);
    expect(f.searches).toEqual(["repo:o/a repo:o/b is:issue is:open label:x", "repo:o/a is:issue is:open label:x", "repo:o/b is:issue is:open label:x"]);
  });

  it("searches again per repo when a merged search is cut off, and says complete per request", async () => {
    const both = await instance(["o/a", "o/b"]);
    const onlyA = await instance(["o/a"]);
    f.addIssue("o/a", 1, { labels: ["x"] });
    f.addIssue("o/b", 2, { labels: ["x"] });
    const real = f.asGitHub().searchIssues;
    override = async (q, r) => {
      const found = await real(q, r);
      return Object.assign([...found], { complete: !!r && r !== "o/b" });
    };
    const [x, y] = await Promise.all([both.poll({ search: "label:x" }), onlyA.poll({ search: "label:x" })]);
    expect(x.complete).toBe(false);
    expect(y.complete).toBe(true);
    expect(refs(x)).toEqual(["o/a#1", "o/b#2"]);
    expect(refs(y)).toEqual(["o/a#1"]);
  });

  it("searches repo by repo when GitHub refuses the merged search", async () => {
    const a = await instance(["o/a", "o/b"]);
    f.addIssue("o/a", 1, { labels: ["x"] });
    f.addIssue("o/b", 2, { labels: ["x"] });
    const real = f.asGitHub().searchIssues;
    override = async (q, r) => {
      if (!r) throw new GitHubError("GitHub 422", 422);
      return real(q, r);
    };
    expect(refs(await a.poll({ search: "label:x" }))).toEqual(["o/a#1", "o/b#2"]);
  });

  it("shares a search that names its own scope only by exact text", async () => {
    const a = await instance(["o/a"]);
    const b = await instance(["o/b"]);
    f.addIssue("o/a", 1, { labels: ["x"] });
    f.addIssue("o/b", 2, { labels: ["x"] });
    const [ra, rb] = await Promise.all([a.poll({ search: "org:o label:x" }), b.poll({ search: "org:o label:x" })]);
    expect(f.searches).toEqual(["is:issue is:open org:o label:x"]);
    expect(refs(ra)).toEqual(["o/a#1"]);
    expect(refs(rb)).toEqual(["o/b#2"]);
    await b.poll({ search: "org:o label:y" });
    expect(f.searches).toHaveLength(2);
  });

  it("looks up a repo's visibility once for all instances", async () => {
    const a = await instance(["o/a", "o/b"]);
    const b = await instance(["o/b", "o/c"]);
    for (const r of ["o/a", "o/b", "o/c"]) f.addIssue(r, 1, { labels: ["x"] });
    await Promise.all([a.poll({ search: "label:x" }), b.poll({ search: "label:x" })]);
    expect(calls("repo")).toBe(3);
  });

  it("shares a permission read for 20 seconds, then reads it again", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const a = await instance(["o/a"]);
    const b = await instance(["o/a"]);
    f.addIssue("o/a", 1, { labels: ["x"], author: "stranger", association: "NONE" });
    f.perms.set("stranger", "write");
    await Promise.all([a.poll({ search: "label:x" }), b.poll({ search: "label:x" })]);
    expect(calls("permission")).toBe(1);
    vi.advanceTimersByTime(21_000);
    f.perms.set("stranger", "none");
    const r = await a.poll({ search: "label:x" });
    expect(calls("permission")).toBe(2);
    expect((r.items[0] as IntakeItem).trust!.authorTrusted).toBe(false);
  });

  it("decides trust per trigger from that trigger's own labels", async () => {
    const a = await instance(["o/a", "o/b"]);
    const b = await instance(["o/a", "o/b"]);
    f.addIssue("o/a", 1, { labels: ["one", "two"], author: "stranger", association: "NONE" });
    f.label("o/a", 1, "one", "bot");
    f.label("o/a", 1, "two", "bot");
    const [ra, rb] = await Promise.all([a.poll({ search: "label:one" }), b.poll({ search: "label:two" })]);
    expect(ra.items[0]!.trust!.labels.map((l) => l.label)).toEqual(["one"]);
    expect(rb.items[0]!.trust!.labels.map((l) => l.label)).toEqual(["two"]);
  });

  it("sorts per trigger from one search, and reads priorities for both in one call", async () => {
    const a = await instance(["o/a", "o/b"]);
    const b = await instance(["o/a", "o/b"]);
    f.addIssue("o/a", 1, { labels: ["x"] });
    f.addIssue("o/b", 2, { labels: ["x"] });
    f.addIssue("o/a", 3, { labels: ["x"] });
    f.setPriority("o/a", 3, "Urgent");
    const [newest, oldest] = await Promise.all([a.poll({ search: "label:x", sort: "newest" }), b.poll({ search: "label:x", sort: "oldest" })]);
    expect(f.searches).toHaveLength(1);
    expect(refs(newest)).toEqual(["o/a#3", "o/b#2", "o/a#1"]);
    expect(refs(oldest)).toEqual(["o/a#1", "o/b#2", "o/a#3"]);
    const [p1, p2] = await Promise.all([a.poll({ search: "label:x", sort: "priority" }), b.poll({ search: "label:x", sort: "priority" })]);
    expect(refs(p1)[0]).toBe("o/a#3");
    expect(refs(p2)[0]).toBe("o/a#3");
    expect(calls("issuePriorities")).toBe(1);
  });

  it("logs a merge once", async () => {
    const a = await instance(["o/a"]);
    const b = await instance(["o/b"]);
    f.addIssue("o/a", 1, { labels: ["x"] });
    await Promise.all([a.poll({ search: "label:x" }), b.poll({ search: "label:x" })]);
    await Promise.all([a.poll({ search: "label:x" }), b.poll({ search: "label:x" })]);
    expect([...a.logs, ...b.logs].filter((l) => /one search for 2 checks/.test(l))).toHaveLength(1);
  });

  it("works with no shared store, keeping its own caches", async () => {
    const a = await instance(["o/a", "o/b"], { store: null });
    f.addIssue("o/a", 1, { labels: ["x"] });
    expect(refs(await a.poll({ search: "label:x" }))).toEqual(["o/a#1"]);
    await a.poll({ search: "label:x" });
    expect(calls("repo")).toBe(2);
  });

  it("says what a poll would share under", async () => {
    const a = await instance(["o/a"]);
    const b = await instance(["o/b"]);
    const k = (i: { impl: ConnectorImpl }, q: unknown) => i.impl.intake!.shareKey!(q);
    expect(k(a, { search: "label:x" })).toBe(k(b, { search: "label:x" }));
    expect(k(a, { search: "label:x" })).toBe("search:is:issue is:open label:x");
    expect(k(a, { search: "org:o label:x" })).toBe("search:is:issue is:open org:o label:x");
    expect(k(a, {})).toBeNull();
  });
});

describe("merged queries", () => {
  it("splits repos into chunks", () => {
    const repos = Array.from({ length: REPOS_PER_SEARCH + 3 }, (_, i) => `o/r${i}`);
    const out = mergedQueries("is:issue  label:x", repos);
    expect(out.map((c) => c.repos.length)).toEqual([REPOS_PER_SEARCH, 3]);
    expect(out[1]!.query).toBe("repo:o/r10 repo:o/r11 repo:o/r12 is:issue label:x");
  });

  it("searches an advanced query repo by repo, in brackets, since advanced search ANDs repo:", () => {
    expect(mergedQueries("is:issue (no:assignee OR assignee:@me)", ["o/a", "o/b"])).toEqual([
      { query: "repo:o/a (is:issue (no:assignee OR assignee:@me))", repos: ["o/a"] },
      { query: "repo:o/b (is:issue (no:assignee OR assignee:@me))", repos: ["o/b"] },
    ]);
  });

  it("keeps a query under the length cap", () => {
    const repos = Array.from({ length: 8 }, (_, i) => `owner/${"x".repeat(150)}${i}`);
    const out = mergedQueries("label:x", repos);
    expect(out.length).toBeGreaterThan(1);
    for (const c of out) expect(c.query.length).toBeLessThanOrEqual(1000);
    expect(out.flatMap((c) => c.repos)).toEqual(repos);
  });
});

// Keeps the type import used.
export type _Unused = GitHub;
