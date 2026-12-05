import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import github from "../../src/connectors/github.js";
import { setGitHubFactoryForTests } from "../../src/github/client.js";
import { claimsOn, liveClaim } from "../../src/github/coordinator.js";
import { formatMarker } from "../../src/github/markers.js";
import { bodyWithRunMarker } from "../../src/github/pr.js";
import type { ConnectorImpl, IntakeItem } from "../../src/sdk/index.js";
import { FakeGitHub } from "./fakes.js";

/** The GitHub connector against an in-memory GitHub: intake, claims and tools. */

const A = "o/app";
const B = "o/lib";
let f: FakeGitHub;
let factoryCalls: { token?: string }[];

beforeEach(() => {
  f = new FakeGitHub("bot");
  factoryCalls = [];
  setGitHubFactoryForTests((o) => {
    factoryCalls.push(o);
    return f.asGitHub();
  });
});
afterEach(() => setGitHubFactoryForTests(null));

async function connector(config: Record<string, unknown> = {}, secrets: Record<string, string> = {}) {
  const logs: string[] = [];
  const raw = { repos: [{ repo: A, default: true }, { repo: B }], instance: "bot@test", ...config };
  const parsed = (github.configSchema!(z as never) as z.ZodType).parse(raw);
  const impl = (await github.create({ id: "gh", name: "GitHub", config: parsed, secret: async (n) => secrets[n], log: (m) => logs.push(m), z: z as never })) as ConnectorImpl;
  return { impl, logs, poll: async (q: unknown) => (await impl.intake!.poll(q, null)).items as IntakeItem[] };
}

const claim = (job: string, run: string, instance: string) => `${formatMarker("claim", { job, run, instance })}\nWorking on it.`;

describe("GitHub connector intake", () => {
  it("lists the triage queue across repos, skipping what isn't ours to take", async () => {
    const { poll } = await connector();
    f.addIssue(A, 1, { labels: ["needs-triage"] });
    f.addIssue(B, 2, { labels: ["needs-triage"] });
    f.addIssue(A, 3, { labels: ["needs-triage", "question"] }); // waiting on a question
    f.addIssue(A, 4, { labels: ["needs-triage"], assignees: ["alice"] }); // someone else's
    f.addIssue(A, 5, { labels: ["needs-triage"], state: "closed" });
    f.addIssue(A, 6, { labels: ["needs-triage"] });
    f.perms.set("alice", "write");
    f.comment(A, 6, claim("implement", "r1", "alice@desk"), "alice"); // another machine's live claim
    f.addIssue(A, 7, { labels: ["needs-triage", "night-shift"] }); // label-claimed elsewhere
    f.addIssue(A, 8, { labels: ["ai-ready"] });
    f.addIssue(A, 9, { labels: ["needs-triage"] });
    f.comment(A, 9, claim("implement", "r2", "bot@test")); // our own claim: still offered

    const items = await poll({ queue: "triage" });
    expect(items.map((i) => i.ref)).toEqual([`${A}#1`, `${B}#2`, `${A}#9`]);
    expect(items[0]).toMatchObject({ title: "Issue 1", body: "Body of 1", url: `https://github.com/${A}/issues/1`, data: { kind: "issue", repo: A, number: 1, queue: "triage" } });
    expect(items[0]!.version).toBeUndefined();
    expect((await poll({ queue: "ready" })).map((i) => i.ref)).toEqual([`${A}#8`]);
    expect((await poll({ queue: "triage", repos: ["lib"] })).map((i) => i.ref)).toEqual([`${B}#2`]);
    expect(f.writes).toEqual([]); // intake never writes
  });

  it("puts the owner's ordered refs first", async () => {
    const { poll } = await connector({ order: [`${B}#2`] });
    f.addIssue(A, 1, { labels: ["needs-triage"] });
    f.addIssue(B, 2, { labels: ["needs-triage"] });
    expect((await poll({ queue: "triage" })).map((i) => i.ref)).toEqual([`${B}#2`, `${A}#1`]);
  });

  it("uses per-repo labels, and a search queue that a spec marker leaves", async () => {
    const { poll } = await connector({ repos: [{ repo: A, default: true, labels: { needs_triage: "bug" } }, { repo: B, queues: { triage: "no:label" } }] });
    f.addIssue(A, 1, { labels: ["bug"] });
    f.addIssue(A, 2, { labels: ["needs-triage"] });
    f.addIssue(B, 3);
    f.addIssue(B, 4);
    f.comment(B, 4, `Spec.\n\n${formatMarker("spec", { run: "r1", outcome: "ready" })}`);
    const items = await poll({ queue: "triage" });
    expect(items.map((i) => i.ref)).toEqual([`${A}#1`, `${B}#3`]);
    // A spec marker by someone without write access doesn't count.
    f.perms.set("mallory", "read");
    f.comment(B, 3, formatMarker("spec", { run: "r2" }), "mallory");
    expect((await poll({ queue: "triage" })).map((i) => i.ref)).toContain(`${B}#3`);
  });

  it("finds our open PRs that need maintenance, with one listing for all repos", async () => {
    const { poll } = await connector();
    f.perms.set("alice", "write");
    const marked = bodyWithRunMarker("Fix", { runId: "ns2-1", ticket: `${A}#40`, instance: "bot", playerFacing: false });
    f.addIssue(A, 40, { state: "closed" });
    f.addPR({ repo: A, number: 10, mergeable: "CONFLICTING", body: marked, author: "alice" }); // ours by marker
    f.addPR({ repo: B, number: 11, checks: "FAILURE" }); // ours by author
    f.addPR({ repo: A, number: 12, checks: "FAILURE", author: "alice" }); // not ours
    f.addPR({ repo: A, number: 13, mergeable: "CONFLICTING", isCrossRepository: true, body: marked }); // a fork
    f.addPR({ repo: A, number: 14 }); // fine
    f.addPR({ repo: A, number: 15, checks: "ERROR", headRefOid: "f".repeat(40) });
    f.comment(A, 15, formatMarker("hold", { head: "f".repeat(12), at: "2026-01-01T00:00:00Z" })); // held
    f.addPR({ repo: A, number: 16, mergeable: "CONFLICTING" });
    f.comment(A, 16, claim("resolve", "r9", "alice@desk"), "alice"); // being resolved elsewhere
    f.addIssue(A, 41, { assignees: ["alice"] });
    f.addPR({ repo: A, number: 17, mergeable: "CONFLICTING", closingIssues: [{ repo: A, number: 41 }] }); // its ticket is busy

    f.calls = [];
    const items = await poll({ prs: "maintenance" });
    expect(items.map((i) => i.ref)).toEqual([`${A}#10`, `${B}#11`]);
    expect(f.calls.filter((c) => c === "listOpenPRsIn")).toHaveLength(1);
    expect(f.calls).not.toContain("listComments"); // the listing carried them
    expect(items[0]).toMatchObject({
      version: `conflict:${"a".repeat(40)}:${"b".repeat(40)}`,
      data: { kind: "pr", repo: A, number: 10, problem: "conflict", branch: "nightshift/pr-10", base: "main", ticket: `${A}#40` },
    });
    expect(items[1]!.data).toMatchObject({ problem: "checks", ticket: null });
    expect(items[1]!.body).toMatch(/Checks fail/);

    // Comments that didn't fit in the listing are read separately.
    f.listingCarriesComments = false;
    expect((await poll({ prs: "maintenance" })).map((i) => i.ref)).toEqual([`${A}#10`, `${B}#11`]);
    expect(f.calls).toContain("listComments");
  });

  it("refuses a query it doesn't understand and repos it doesn't have", async () => {
    const { poll } = await connector();
    await expect(poll({})).rejects.toThrow(/needs one of/);
    await expect(poll({ queue: "triage", repos: ["x/y"] })).rejects.toThrow(/isn't one of this connector's repos/);
  });
});

describe("GitHub connector claims", () => {
  it("claims with a comment marker, recognises its own, and loses to another machine", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1);
    expect(await impl.claim!(`${A}#1`, "comment", "w1")).toBe(true);
    expect(liveClaim(await claimsOn(f.asGitHub(), A, 1), "implement")).toMatchObject({ run: "w1", instance: "bot@test" });
    // Claiming again (e.g. after a restart) keeps it rather than posting a second claim.
    const before = f.bodies(A, 1).length;
    expect(await impl.claim!(`${A}#1`, "comment", "w1")).toBe(true);
    expect(f.bodies(A, 1)).toHaveLength(before);

    await impl.release!(`${A}#1`, "comment", "w1");
    expect(liveClaim(await claimsOn(f.asGitHub(), A, 1), "implement")).toBeUndefined();

    f.perms.set("alice", "write");
    f.addIssue(A, 2);
    f.comment(A, 2, claim("implement", "x", "alice@desk"), "alice", new Date(Date.now() - 60_000));
    expect(await impl.claim!(`${A}#2`, "comment", "w2")).toBe(false);
  });

  it("claims a PR as resolve work, and issues with the configured job", async () => {
    const { impl } = await connector({ claimJob: "triage" });
    f.addPR({ repo: A, number: 5 });
    f.addIssue(A, 6);
    expect(await impl.claim!(`${A}#5`, "comment", "w1")).toBe(true);
    expect(await impl.claim!(`${A}#6`, "comment", "w2")).toBe(true);
    expect(liveClaim(await claimsOn(f.asGitHub(), A, 5), "resolve")?.run).toBe("w1");
    expect(liveClaim(await claimsOn(f.asGitHub(), A, 6), "triage")?.run).toBe("w2");
  });

  it("claims with the assignee or a label", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1);
    f.addIssue(A, 2, { assignees: ["alice"] });
    expect(await impl.claim!(`${A}#1`, "assignee", "w")).toBe(true);
    expect(await impl.claim!(`${A}#2`, "assignee", "w")).toBe(false);
    expect(f.issues.get(`${A}#1`)!.assignees).toEqual(["bot"]);
    await impl.release!(`${A}#1`, "assignee", "w");
    expect(f.issues.get(`${A}#1`)!.assignees).toEqual([]);

    f.addIssue(A, 3);
    f.addIssue(A, 4, { labels: ["night-shift"] });
    expect(await impl.claim!(`${A}#3`, "label", "w")).toBe(true);
    expect(await impl.claim!(`${A}#3`, "label", "w")).toBe(true);
    expect(await impl.claim!(`${A}#4`, "label", "w")).toBe(false);
    await impl.release!(`${A}#3`, "label", "w");
    expect(f.issues.get(`${A}#3`)!.labels).toEqual([]);
    await expect(impl.claim!(`${A}#3`, "smoke-signal", "w")).rejects.toThrow(/can't claim/);
  });
});

describe("GitHub connector tools", () => {
  it("reads issues and comments, with the markers taken out", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1, { title: "Crash", labels: ["bug"] });
    f.comment(A, 1, `Taking this.\n${formatMarker("claim", { job: "implement", run: "r", instance: "bot@x" })}`);
    expect(await impl.call("get_issue", { ref: "app#1" })).toMatchObject({ ref: `${A}#1`, title: "Crash", labels: ["bug"], isPR: false });
    const comments = (await impl.call("list_comments", { ref: `${A}#1` })) as { body: string; nightshift: string[] }[];
    expect(comments[0]).toMatchObject({ body: "Taking this.", nightshift: ["claim"] });
    await expect(impl.call("get_issue", { ref: "x/y#1" })).rejects.toThrow(/isn't an issue or PR in this connector's repos/);
    expect(await impl.call("repos", {})).toEqual([
      { repo: A, short: "app", default: true, path: null, defaultBranch: "main", labels: { needs_triage: "needs-triage", ready: "ai-ready", question: "question", manual_review: null } },
      { repo: B, short: "lib", default: false, path: null, defaultBranch: "main", labels: { needs_triage: "needs-triage", ready: "ai-ready", question: "question", manual_review: null } },
    ]);
    f.files.set(`${A}@main:README.md`, "hello");
    expect(await impl.call("read_file", { path: "README.md" })).toEqual({ path: "README.md", exists: true, content: "hello" });
  });

  it("writes comments, labels and closes, only where asked", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1, { labels: ["needs-triage"] });
    await impl.call("comment", { ref: `${A}#1`, body: "Spec" });
    await impl.call("add_labels", { ref: `${A}#1`, labels: ["ai-ready"] });
    expect(await impl.call("remove_label", { ref: `${A}#1`, label: "needs-triage" })).toMatchObject({ removed: "needs-triage" });
    expect(await impl.call("remove_label", { ref: `${A}#1`, label: "absent" })).toMatchObject({ removed: null });
    await impl.call("close_issue", { ref: `${A}#1`, reason: "not_planned" });
    expect(f.writes).toEqual([`comment ${A}#1`, `label+ ${A}#1 ai-ready`, `label- ${A}#1 needs-triage`, `close ${A}#1`]);
    expect(f.issues.get(`${A}#1`)).toMatchObject({ state: "closed", labels: ["ai-ready"] });
  });

  it("opens a PR, or returns the one already open from the branch", async () => {
    const { impl } = await connector();
    const a = (await impl.call("create_pr", { repo: "lib", head: "nightshift/1-x", title: "X", body: "b" })) as { ref: string; existing: boolean };
    expect(a.existing).toBe(false);
    expect(a.ref).toMatch(new RegExp(`^${B}#\\d+$`));
    const b = (await impl.call("create_pr", { repo: "lib", head: "nightshift/1-x", title: "X", body: "b" })) as { ref: string; existing: boolean };
    expect(b).toMatchObject({ ref: a.ref, existing: true });
    expect(f.writes.filter((w) => w.startsWith("pr "))).toEqual([`pr ${B} nightshift/1-x->main`]);
  });

  it("merges a PR that passes the gate, deletes its branch and closes its ticket", async () => {
    const { impl } = await connector();
    f.addIssue(A, 7);
    const body = bodyWithRunMarker("Fix", { runId: "ns2-1", ticket: `${A}#7`, instance: "bot", playerFacing: false });
    f.addPR({ repo: A, number: 20, body, headRefName: "nightshift/7-fix" });
    const r = await impl.call("merge_pr", { ref: `${A}#20`, sha: "a".repeat(40) });
    expect(r).toMatchObject({ merged: true, closed: [`${A}#7`] });
    expect(f.merges).toEqual([{ repo: A, n: 20, subject: "Merge pull request #20 from o/nightshift/7-fix" }]);
    expect(f.writes).toContain(`delete-branch ${A} nightshift/7-fix`);
    expect(f.issues.get(`${A}#7`)!.state).toBe("closed");
    // The merge claim was released.
    expect(liveClaim(await claimsOn(f.asGitHub(), A, 20), "merge")).toBeUndefined();
  });

  it("refuses to merge a draft, a held head, a moved head or one another machine is merging", async () => {
    const { impl } = await connector();
    f.addPR({ repo: A, number: 21, isDraft: true });
    await expect(impl.call("merge_pr", { ref: `${A}#21` })).rejects.toThrow(/draft/);
    f.addPR({ repo: A, number: 22 });
    await expect(impl.call("merge_pr", { ref: `${A}#22`, sha: "0".repeat(40) })).rejects.toThrow(/new commits/);
    f.comment(A, 22, formatMarker("hold", { head: "a".repeat(12), at: "2026-01-01T00:00:00Z" }));
    await expect(impl.call("merge_pr", { ref: `${A}#22` })).rejects.toThrow(/held/);
    f.addPR({ repo: A, number: 23 });
    f.perms.set("alice", "write");
    f.comment(A, 23, claim("merge", "m1", "alice@desk"), "alice", new Date(Date.now() - 60_000));
    await expect(impl.call("merge_pr", { ref: `${A}#23` })).rejects.toThrow(/Another machine is merging/);
    expect(f.merges).toEqual([]);
  });

  it("renews its own claims once they are half way to expiring", async () => {
    const { impl } = await connector();
    f.addIssue(A, 1);
    expect(await impl.claim!(`${A}#1`, "comment", "w1")).toBe(true);
    expect(await impl.call("keep_claim", { ref: `${A}#1` })).toMatchObject({ renewed: 0 });
    const c = f.comments.get(`${A}#1`)![0]!;
    c.created_at = c.updated_at = new Date(Date.now() - 90 * 60_000).toISOString();
    expect(await impl.call("keep_claim", { ref: `${A}#1` })).toMatchObject({ renewed: 1 });
    expect(Date.now() - Date.parse(f.comments.get(`${A}#1`)![0]!.updated_at)).toBeLessThan(60_000);
  });

  it("approves a PR with a review", async () => {
    const { impl } = await connector();
    f.addPR({ repo: A, number: 30, reviewDecision: "REVIEW_REQUIRED", author: "alice" });
    await impl.call("approve_pr", { ref: `${A}#30` });
    expect(f.writes).toEqual([`review ${A}#30 APPROVE`]);
  });
});

describe("GitHub connector status and token", () => {
  it("reports the login, and a rate-limit pause", async () => {
    const { impl } = await connector();
    expect(await impl.status!()).toMatchObject({ ok: true, detail: expect.stringContaining("Signed in as bot") });
    f.blocked = new Date(Date.now() + 60_000);
    expect(await impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/rate limit/) });
  });

  it("uses the token secret when set to, and never logs it", async () => {
    const missing = await connector({ token: "secret" });
    expect(await missing.impl.status!()).toMatchObject({ ok: false, detail: expect.stringMatching(/No "token" secret/) });
    const { impl, logs } = await connector({ token: "secret" }, { token: "s3cr3t-value" });
    f.addPR({ repo: A, number: 1 });
    await impl.call("merge_pr", { ref: `${A}#1` });
    expect(factoryCalls.at(-1)).toMatchObject({ token: "s3cr3t-value" });
    expect(logs.join("\n")).not.toContain("s3cr3t-value");
    // The default asks `gh` (through the shared client), passing no token of its own.
    await (await connector()).impl.status!();
    expect(factoryCalls.at(-1)!.token).toBeUndefined();
  });
});
