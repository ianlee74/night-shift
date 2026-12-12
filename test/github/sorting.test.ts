import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import github from "../../src/connectors/github.js";
import { setGitHubFactoryForTests } from "../../src/github/client.js";
import type { ConnectorImpl, IntakeItem } from "../../src/sdk/index.js";
import { priorityOf } from "../../src/shared/priority.js";
import { scopeQuery } from "../../src/core/engine.js";
import { FakeGitHub } from "./fakes.js";

const A = "o/app";
const B = "o/lib";
let f: FakeGitHub;

beforeEach(() => {
  f = new FakeGitHub("bot");
  setGitHubFactoryForTests(() => f.asGitHub());
});
afterEach(() => setGitHubFactoryForTests(null));

async function connector() {
  const logs: string[] = [];
  const whole = (github.configSchema!(z as never) as z.ZodType).parse({});
  const parsed = github.forPipeline!(whole, { repos: [{ repo: A, access: "merge" }, { repo: B, access: "merge" }], project: "Game" });
  const impl = (await github.create({ id: "gh", name: "GitHub", config: parsed, secret: async () => undefined, log: (m) => logs.push(m), z: z as never })) as ConnectorImpl;
  return { logs, poll: async (q: unknown) => (await impl.intake!.poll(q, null)).items as IntakeItem[] };
}
const refs = (items: IntakeItem[]) => items.map((i) => i.ref);

describe("GitHub connector sorting", () => {
  it("keeps oldest first across the repos by default and for oldest", async () => {
    const { poll } = await connector();
    f.addIssue(A, 3, { labels: ["x"] });
    f.addIssue(B, 2, { labels: ["x"] });
    f.addIssue(A, 1, { labels: ["x"] });
    const want = [`${A}#1`, `${B}#2`, `${A}#3`];
    expect(refs(await poll({ search: "label:x" }))).toEqual(want);
    expect(refs(await poll({ search: "label:x", sort: "oldest" }))).toEqual(want);
  });

  it("sorts newest and recently updated first across repos", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["x"], updated_at: "2026-03-01T00:00:00Z" });
    f.addIssue(B, 2, { labels: ["x"], updated_at: "2026-02-01T00:00:00Z" });
    f.addIssue(A, 3, { labels: ["x"], updated_at: "2026-02-01T00:00:00Z" });
    expect(refs(await poll({ search: "label:x", sort: "newest" }))).toEqual([`${A}#3`, `${B}#2`, `${A}#1`]);
    expect(refs(await poll({ search: "label:x", sort: "updated" }))).toEqual([`${A}#1`, `${B}#2`, `${A}#3`]);
  });

  it("sorts by priority across repos, ties oldest first, none last, and shows data.priority", async () => {
    const { poll } = await connector();
    for (const [repo, n] of [[A, 1], [B, 2], [A, 3], [B, 4], [A, 5]] as const) f.addIssue(repo, n, { labels: ["x"] });
    f.setPriority(A, 1, "Low");
    f.setPriority(B, 2, "Urgent");
    f.setPriority(A, 3, "High");
    f.setPriority(B, 4, "Urgent");
    f.issues.get(`${A}#5`)!.node_id = "n5";
    const items = await poll({ search: "label:x", sort: "priority" });
    expect(refs(items)).toEqual([`${B}#2`, `${B}#4`, `${A}#3`, `${A}#1`, `${A}#5`]);
    expect(items.map((i) => (i.data as { priority: unknown }).priority)).toEqual(["Urgent", "Urgent", "High", "Low", null]);
  });

  it("falls back to priorityLabels, and native priority wins", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["x", "P2"] });
    f.addIssue(A, 2, { labels: ["x", "P1"] });
    f.addIssue(A, 3, { labels: ["x", "P2"] });
    f.setPriority(A, 3, "Urgent");
    const got = await poll({ search: "label:x", sort: "priority", priorityLabels: ["P0", "P1", "P2"] });
    expect(refs(got)).toEqual([`${A}#3`, `${A}#2`, `${A}#1`]);
  });

  it("survives a priority read failure, warns once, and uses labels", async () => {
    const { poll, logs } = await connector();
    f.addIssue(A, 1, { labels: ["x"] });
    f.addIssue(A, 2, { labels: ["x", "P0"] });
    f.issues.get(`${A}#1`)!.node_id = "n1";
    f.failPriorities = true;
    const q = { search: "label:x", sort: "priority", priorityLabels: ["P0"] };
    const items = await poll(q);
    await poll(q);
    expect(refs(items)).toEqual([`${A}#2`, `${A}#1`]);
    expect((items[0]!.data as { priority: unknown }).priority).toBeNull();
    expect(logs.filter((l) => /priorities/.test(l))).toHaveLength(1);
  });

  it("reads priorities only when sorting by priority, and caches them while unchanged", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["x"] });
    f.setPriority(A, 1, "High");
    await poll({ search: "label:x", sort: "newest" });
    expect(f.calls).not.toContain("issuePriorities");
    await poll({ search: "label:x", sort: "priority" });
    await poll({ search: "label:x", sort: "priority" });
    expect(f.calls.filter((c) => c === "issuePriorities")).toHaveLength(1);
  });

  it("gives data.priority to issues, not PRs", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["x"] });
    f.addIssue(A, 2, { labels: ["x"], isPR: true });
    const [i] = await poll({ search: "label:x is:issue" });
    const [p] = await poll({ search: "label:x is:pr" });
    expect(i!.data).toHaveProperty("priority", null);
    expect(p!.data).not.toHaveProperty("priority");
  });
});

describe("priority rank", () => {
  it("ranks by name table or option position", () => {
    expect(["Urgent", "critical", "P0", "High", "P1", "Medium", "Normal", "P2", "Low", "P3", "Other"].map((n) => priorityOf(n).rank)).toEqual([0, 0, 0, 1, 1, 2, 2, 2, 3, 3, 50]);
    expect(priorityOf("Other", 4).rank).toBe(4);
  });
});

describe("scopeQuery", () => {
  it("leaves a query without order keys as it is", () => {
    const q = { search: "label:x" };
    expect(scopeQuery(q)).toBe(q);
    expect(scopeQuery(undefined)).toBeNull();
  });
  it("drops sort and priorityLabels", () => {
    expect(scopeQuery({ search: "label:x", sort: "priority", priorityLabels: ["P0"] })).toEqual({ search: "label:x" });
  });
});
