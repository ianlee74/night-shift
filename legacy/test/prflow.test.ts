import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { adoptedBody } from "../src/adopt.js";
import { AppSettingsSchema } from "../src/appSettings.js";
import { Engine, type ProjectCtx } from "../src/engine.js";
import { PullRequestsJob } from "../src/jobs/pullRequests.js";
import { formatMarker } from "../src/markers.js";
import { parseProjectConfig } from "../src/projectConfig.js";
import { Store } from "../src/store.js";
import { FakeGitHub, FakeRunner, fakeWorktrees, makePR, settle } from "./fakes.js";

const G = "o/game";
const C = "o/content";
process.env.NIGHTSHIFT_HOME ??= fs.mkdtempSync(path.join(os.tmpdir(), "ap-home-"));

const CFG = `version: 1
name: T
repos:
  - { repo: ${G}, short: game, default: true, workers_start_here: true }
  - { repo: ${C}, short: content }
jobs:
  pull_requests:
    release: { batch_marker: "[skip ci]", releases_on: merge_to_default }
    merge_order: [content, game]
release_notes: { channel: discord }
`;

function setup() {
  const parsed = parseProjectConfig(CFG);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const f = new FakeGitHub("bot");
  f.perms.set("alice", "write");
  let t = Date.now();
  f.clock = () => new Date(t);
  const runner = new FakeRunner();
  const store = new Store(":memory:");
  const settings = AppSettingsSchema.parse({});
  const engine = new Engine({
    store,
    gh: f.asGitHub(),
    runner,
    settings: () => settings,
    instance: "bot@pc",
    login: "bot",
    log: () => {},
    worktrees: fakeWorktrees().ops as never,
    now: () => new Date(t),
  });
  const p: ProjectCtx = {
    key: G,
    entry: { repo: G, checkout: os.tmpdir(), enabled: true, automation: true, paused: [] } as never,
    cfg: parsed.config,
    defaultBranch: "main",
  };
  const job = new PullRequestsJob(engine);
  const advance = (min: number) => (t += min * 60_000);
  return { f, runner, store, engine, p, job, advance };
}

function ourPR(f: FakeGitHub, repo: string, n: number, o: { instance?: string; ticket?: string; playerFacing?: boolean } & Record<string, unknown> = {}) {
  const { instance = "bot@pc", ticket = `${G}#1`, playerFacing = true, ...rest } = o;
  const pr = makePR({
    repo,
    number: n,
    body: adoptedBody("Change", { runId: `r${n}`, ticket, instance, playerFacing }),
    ...rest,
  });
  f.prs.push(pr);
  return pr;
}

describe("pull request job", () => {
  let s: ReturnType<typeof setup>;
  beforeEach(() => {
    s = setup();
  });

  it("lists every repo's PRs in one call and uses the comments that come with them", async () => {
    ourPR(s.f, G, 5, { isDraft: true });
    ourPR(s.f, C, 6, { isDraft: true });
    s.f.comment(G, 5, "hello", "alice");
    const { ours } = await s.job.collect(s.p);
    expect(ours.map((x) => x.c.pr.number).sort()).toEqual([5, 6]);
    expect(ours.find((x) => x.c.pr.number === 5)!.comments.map((c) => c.body)).toEqual(["hello"]);
    expect(s.f.calls.filter((c) => c === "listOpenPRsIn")).toHaveLength(1);
    expect(s.f.calls).not.toContain("listOpenPRs");
    expect(s.f.calls).not.toContain("listComments");
    expect(ours[0]!.c.pr).not.toHaveProperty("comments");
  });

  it("reads a PR's comments itself when the listing didn't carry them", async () => {
    ourPR(s.f, G, 5, { isDraft: true });
    s.f.comment(G, 5, "hello", "alice");
    s.f.listingCarriesComments = false;
    const { ours } = await s.job.collect(s.p);
    expect(ours[0]!.comments.map((c) => c.body)).toEqual(["hello"]);
    expect(s.f.calls.filter((c) => c === "listComments")).toHaveLength(1);
  });

  it("the creator merges a ready PR at once, closes the ticket and writes one release note", async () => {
    s.f.addIssue(G, 1);
    s.f.workflows.add(`${G}/nightshift-release-note.yml`);
    ourPR(s.f, G, 5, { closingIssues: [{ repo: G, number: 1 }] });
    await s.job.cycle(s.p, { force: true });

    expect(s.f.merges).toEqual([{ repo: G, n: 5, subject: "Merge pull request #5 from o/claude/pr-5" }]);
    const prComments = s.f.comments.get(`${G}#5`)!.map((c) => c.body);
    expect(prComments.some((b) => b.includes("nightshift:ready"))).toBe(true);
    const claim = prComments.find((b) => b.includes("nightshift:claim") && b.includes("job=merge"))!;
    expect(claim).toMatch(/Merged\.\n\nReleased\.$/);
    expect(s.f.issues.get(`${G}#1`)!.state).toBe("closed");

    const note = s.runner.last();
    expect(note.job).toBe("release-note");
    s.runner.end(note.runId, { report: { status: "done", summary: "ok", note: "New: forest map." } });
    await settle();
    expect(s.f.dispatches).toHaveLength(1);
    expect(s.f.dispatches[0]!.inputs).toMatchObject({ note: "New: forest map.", test: "false" });
    expect(s.f.comments.get(`${G}#5`)!.some((c) => c.body.includes("nightshift:release-note"))).toBe(true);

    // A second settle of the same release is a no-op.
    await (s.job as unknown as { settleNote: (r: unknown, n: string) => Promise<void> }).settleNote(s.store.getRun(note.runId), "Again");
    expect(s.f.dispatches).toHaveLength(1);
  });

  it("another instance's PR waits out the creator's grace from the ready marker", async () => {
    ourPR(s.f, G, 6, { instance: "alice@desk", playerFacing: false });
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toEqual([]);
    expect(s.f.comments.get(`${G}#6`)!.filter((c) => c.body.includes("nightshift:ready"))).toHaveLength(1);

    s.advance(5);
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toEqual([]);
    // The ready marker is not reposted, so the grace keeps counting from the first one.
    expect(s.f.comments.get(`${G}#6`)!.filter((c) => c.body.includes("nightshift:ready"))).toHaveLength(1);

    s.advance(6);
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => m.n)).toEqual([6]);
  });

  it("never touches PRs that are not ours", async () => {
    s.f.prs.push(makePR({ repo: G, number: 7, body: "A person's PR, no run marker." }));
    ourPR(s.f, G, 8, { isCrossRepository: true });
    ourPR(s.f, G, 9, { author: "mallory" });
    await s.job.cycle(s.p, { force: true });
    expect(s.f.writes).toEqual([]);
  });

  it("a live merge claim from another instance blocks the merge", async () => {
    ourPR(s.f, G, 10, { playerFacing: false });
    s.f.comment(G, 10, `${formatMarker("claim", { job: "merge", run: "m-x", instance: "alice@desk" })}\nMerging.`, "alice", new Date(Date.now() - 60_000));
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toEqual([]);
  });

  it("merges a ticket's PRs together, content first, releasing on the last player-facing merge", async () => {
    ourPR(s.f, G, 11, { ticket: `${G}#1`, playerFacing: true });
    ourPR(s.f, C, 12, { ticket: `${G}#1`, playerFacing: false });
    ourPR(s.f, G, 13, { ticket: `${G}#2`, playerFacing: false });
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => [m.n, m.subject.endsWith("[skip ci]")])).toEqual([
      [12, true],
      [13, true],
      [11, false],
    ]);
  });

  it("holds a ticket's group while any of its PRs is a draft", async () => {
    ourPR(s.f, G, 30, { ticket: `${G}#3`, playerFacing: false });
    ourPR(s.f, C, 31, { ticket: `${G}#3`, playerFacing: false, isDraft: true });
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toEqual([]);
    s.f.prs.find((p) => p.number === 31)!.isDraft = false;
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => m.n)).toEqual([31, 30]);
  });

  it("merges none of a group when one PR fails the re-check", async () => {
    ourPR(s.f, G, 32, { ticket: `${G}#4`, playerFacing: false });
    ourPR(s.f, C, 33, { ticket: `${G}#4`, playerFacing: false });
    const eng = s.engine as unknown as { d: { gh: Record<string, unknown> } };
    const real = eng.d.gh.getPR as (r: string, n: number) => Promise<Record<string, unknown>>;
    eng.d.gh = { ...eng.d.gh, getPR: async (r: string, n: number) => ({ ...(await real(r, n)), ...(n === 32 ? { mergeStateStatus: "BLOCKED" } : {}) }) };
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toEqual([]);
    for (const n of [32, 33]) {
      expect(s.f.comments.get(`${n === 32 ? G : C}#${n}`)!.find((c) => c.body.includes("job=merge"))!.body).toMatch(/Not merged: state=BLOCKED\./);
    }
  });

  it("with ticket_prs: independent, merges each PR on its own in merge_order", async () => {
    s.p.cfg.jobs.pull_requests.ticket_prs = "independent";
    ourPR(s.f, G, 34, { ticket: `${G}#5`, playerFacing: false });
    ourPR(s.f, C, 35, { ticket: `${G}#5`, playerFacing: false, isDraft: true });
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => m.n)).toEqual([34]);
  });

  it("does not merge when the head moved after the claim", async () => {
    ourPR(s.f, G, 14, { playerFacing: false });
    // Simulate a push between the listing and the re-check.
    const gh = s.f.asGitHub();
    const realGet = gh.getPR;
    let first = true;
    const orig = s.f.asGitHub;
    s.f.asGitHub = () => {
      const g = orig.call(s.f);
      return new Proxy(g, {
        get(t, k) {
          if (k === "getPR" && first) {
            first = false;
            return async (r: string, n: number) => ({ ...(await realGet(r, n)), headRefOid: "d".repeat(40) });
          }
          return (t as never)[k];
        },
      });
    };
    // The engine captured the original client; patch through it instead.
    const eng = s.engine as unknown as { d: { gh: unknown } };
    eng.d.gh = s.f.asGitHub();
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toEqual([]);
    const claim = s.f.comments.get(`${G}#14`)!.find((c) => c.body.includes("job=merge"))!;
    expect(claim.body).toMatch(/Not merged: new commits/);
  });

  it("holds every PR of a manual-review ticket until a person removes the label", async () => {
    s.p.cfg.labels.manual_review = "NEEDS MANUAL REVIEW";
    s.f.addIssue(G, 1, { labels: ["ai-ready", "NEEDS MANUAL REVIEW"] });
    s.f.addIssue(G, 2);
    ourPR(s.f, C, 20, { ticket: `${G}#1`, playerFacing: false });
    ourPR(s.f, G, 21, { ticket: `${G}#2`, playerFacing: false });
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => m.n)).toEqual([21]);
    const item = s.store.openNeedsYou(G).find((n) => n.kind === "manual-review")!;
    expect(item.ref).toBe(`${G}#1`);
    expect(item.message).toContain("NEEDS MANUAL REVIEW");
    // The cycle never touches the label; only the Tested button (as the user) takes it off.
    expect(s.f.writes.some((w) => w.includes("NEEDS MANUAL REVIEW"))).toBe(false);

    s.f.issues.get(`${G}#1`)!.labels = ["ai-ready"];
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => m.n)).toEqual([21, 20]);
    expect(s.store.openNeedsYou(G).some((n) => n.kind === "manual-review")).toBe(false);
  });

  it("the Tested button takes the manual-review label off as the user, and the PRs merge", async () => {
    s.p.cfg.labels.manual_review = "NEEDS MANUAL REVIEW";
    s.f.addIssue(G, 3, { labels: ["ai-ready", "NEEDS MANUAL REVIEW"] });
    ourPR(s.f, G, 22, { ticket: `${G}#3`, playerFacing: false });
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toHaveLength(0);
    await s.job.markTested(s.p, `${G}#3`);
    expect(s.f.issues.get(`${G}#3`)!.labels).toEqual(["ai-ready"]);
    expect(s.f.comments.get(`${G}#3`)!.at(-1)!.body).toMatch(/Tested and approved/);
    expect(s.store.openNeedsYou(G).some((n) => n.kind === "manual-review")).toBe(false);
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => m.n)).toEqual([22]);
  });

  it("starts a resolver for a conflict only after another creator's grace", async () => {
    ourPR(s.f, G, 15, { instance: "alice@desk", mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" });
    await s.job.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(0);
    expect(s.f.comments.get(`${G}#15`)!.filter((c) => c.body.includes("nightshift:conflict"))).toHaveLength(1);

    s.advance(11);
    await s.job.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(1);
    const run = s.runner.last();
    expect(run.job).toBe("resolve");
    expect(s.engine.claimFor(`${G}#15`, "resolve")).toBeDefined();

    // Resolved: GitHub now reports it mergeable; the claim is released.
    s.f.prs.find((p) => p.number === 15)!.mergeable = "MERGEABLE";
    s.runner.end(run.runId, { report: { status: "done", summary: "Merged main" } });
    await settle();
    expect(s.engine.claimFor(`${G}#15`, "resolve")).toBeUndefined();
    const claim = s.f.comments.get(`${G}#15`)!.find((c) => c.body.includes("job=resolve"))!;
    expect(claim.body).toMatch(/Resolved\.\n\nReleased\.$/);
  });

  it("the creator resolves its own conflict at once, and an unresolved one goes to Needs you", async () => {
    ourPR(s.f, G, 16, { mergeable: "CONFLICTING", mergeStateStatus: "DIRTY" });
    await s.job.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(1);
    s.runner.end(s.runner.last().runId, { report: { status: "blocked", summary: "Not mechanical" } });
    await settle();
    expect(s.store.openNeedsYou(G).map((n) => n.kind)).toContain("conflict");
    expect(s.f.prs.find((p) => p.number === 16)!.labels).toEqual([]);
    expect(s.f.comments.get(`${G}#16`)!.filter((c) => c.body.includes("nightshift:hold"))).toHaveLength(1);
  });

  it("a hold marker on the head stops every instance merging it until new commits", async () => {
    const pr = ourPR(s.f, G, 17, { playerFacing: false });
    s.f.comment(G, 17, `${formatMarker("hold", { head: pr.headRefOid, at: new Date().toISOString() })}\nHeld.`, "alice");
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges).toEqual([]);
    pr.headRefOid = "e".repeat(40);
    await s.job.cycle(s.p, { force: true });
    expect(s.f.merges.map((m) => m.n)).toEqual([17]);
  });
});
