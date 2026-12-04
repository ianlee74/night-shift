import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { AppSettingsSchema } from "../src/appSettings.js";
import { claimsOn, liveClaim } from "../src/coordinator.js";
import { Engine, type ProjectCtx } from "../src/engine.js";
import { ImplementationJob } from "../src/jobs/implementation.js";
import { TriageJob } from "../src/jobs/triage.js";
import { formatMarker } from "../src/markers.js";
import { parseProjectConfig } from "../src/projectConfig.js";
import { Store } from "../src/store.js";
import { FakeGitHub, FakeRunner, fakeWorktrees, settle } from "./fakes.js";

const R = "o/game";
process.env.NIGHTSHIFT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ap-home-"));

function setup() {
  const parsed = parseProjectConfig(`version: 1\nname: T\nrepos:\n  - { repo: ${R}, short: game, default: true, workers_start_here: true }\n`);
  if (!parsed.ok) throw new Error(parsed.errors.join("; "));
  const f = new FakeGitHub("bot");
  f.perms.set("owner", "admin");
  const runner = new FakeRunner();
  const wt = fakeWorktrees();
  const store = new Store(":memory:");
  const settings = AppSettingsSchema.parse({});
  const logs: string[] = [];
  const engine = new Engine({
    store,
    gh: f.asGitHub(),
    runner,
    settings: () => settings,
    instance: "bot@pc",
    login: "bot",
    log: (m) => logs.push(m),
    worktrees: wt.ops as never,
  });
  const p: ProjectCtx = {
    key: R,
    entry: { repo: R, checkout: os.tmpdir(), enabled: true, automation: true, paused: [] } as never,
    cfg: parsed.config,
    defaultBranch: "main",
  };
  return { f, runner, wt, store, engine, p, logs };
}

describe("triage job", () => {
  let s: ReturnType<typeof setup>;
  let triage: TriageJob;
  beforeEach(() => {
    s = setup();
    triage = new TriageJob(s.engine);
  });

  it("claims, assigns, runs, then cleans up, adding no labels of its own", async () => {
    s.f.addIssue(R, 1, { labels: ["needs-triage"] });
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(1);
    const spec = s.runner.last();
    expect(spec.prompt.startsWith("/github-automation:triage game#1")).toBe(true);
    let issue = s.f.issues.get(`${R}#1`)!;
    expect(issue.labels).toEqual(["needs-triage"]);
    expect(issue.assignees).toEqual(["bot"]);
    expect(liveClaim(await claimsOn(s.f.asGitHub(), R, 1), "triage")?.run).toBe(spec.runId);

    // A second cycle must not start another run on the same ticket.
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(1);

    s.runner.end(spec.runId, { report: { status: "done", summary: "Spec posted" } });
    await settle();
    issue = s.f.issues.get(`${R}#1`)!;
    expect(issue.assignees).toEqual([]);
    expect(liveClaim(await claimsOn(s.f.asGitHub(), R, 1), "triage")).toBeUndefined();
    expect(s.wt.removed).toHaveLength(1);
    expect(s.store.getRun(spec.runId)!.outcome).toBe("done");
    expect(s.engine.heldClaims()).toEqual([]);
  });

  it("skips tickets someone else is assigned to", async () => {
    s.f.addIssue(R, 2, { labels: ["needs-triage"], assignees: ["alice"] });
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(0);
  });

  it("releases our expired triage claim and the assignment it made, once", async () => {
    const old = new Date(Date.now() - 3 * 3600_000);
    s.f.addIssue(R, 3, { labels: ["needs-triage"], assignees: ["bot"] });
    s.f.comment(R, 3, `${formatMarker("claim", { job: "triage", run: "old", instance: "bot@old" })}\nTriaging.`, "bot", old);
    s.f.events.set(`${R}#3`, [{ event: "assigned", created_at: new Date(old.getTime() + 60_000).toISOString(), actor: "bot", assignee: "bot" }]);
    await triage.cycle(s.p, { force: true });
    const issue = s.f.issues.get(`${R}#3`)!;
    expect(issue.labels).toEqual(["needs-triage"]);
    expect(issue.assignees).toEqual([]);
    expect(s.f.comments.get(`${R}#3`)!.at(-1)!.body).toMatch(/Released a stale triage claim/);
    expect(s.f.comments.get(`${R}#3`)![0]!.body).toMatch(/Released\.$/);
    expect(s.runner.started).toHaveLength(0);
    // Released, so the next cycle triages it instead of posting the notice again.
    await triage.cycle(s.p, { force: true });
    expect(s.f.comments.get(`${R}#3`)!.filter((c) => c.body.includes("stale triage claim"))).toHaveLength(1);
    expect(s.runner.started).toHaveLength(1);
  });

  it("puts a question on Needs you and requeues once answered", async () => {
    s.f.addIssue(R, 4, { labels: ["needs-triage"] });
    await triage.cycle(s.p, { force: true });
    const spec = s.runner.last();
    // The worker asks with a question marker; the app swaps needs-triage for question.
    s.f.comment(R, 4, `${formatMarker("question", { run: spec.runId, job: "triage" })}\nWhich map?`);
    s.runner.end(spec.runId, { report: { status: "question", question: "Which map?" } });
    await settle();
    expect(s.store.openNeedsYou(R).map((n) => n.kind)).toEqual(["question"]);
    expect(s.f.issues.get(`${R}#4`)!.labels).toEqual(["question"]);

    await triage.cycle(s.p, { force: true });
    expect(s.f.issues.get(`${R}#4`)!.labels).toEqual(["question"]);
    expect(s.runner.started).toHaveLength(1);

    s.f.comment(R, 4, "The forest map.", "owner", new Date(Date.now() + 1000));
    await triage.cycle(s.p, { force: true });
    // Requeued and picked straight back up in the same cycle.
    const labels = s.f.issues.get(`${R}#4`)!.labels;
    expect(labels).toContain("needs-triage");
    expect(labels).not.toContain("question");
    expect(s.runner.started).toHaveLength(2);
    // The re-triage brief points at the question and the earlier run, not at its own claim.
    const brief = s.runner.last().prompt;
    expect(brief).toContain("outcome: question");
    expect(brief).not.toContain("other instance");
    expect(brief).toMatch(/kind: question\n\s+url: https:\/\/github.com\/o\/game\/issues\/4#issuecomment-/);
    expect(s.store.openNeedsYou(R)).toEqual([]);
  });
});

describe("triage with a search queue and no labels", () => {
  let s: ReturnType<typeof setup>;
  let triage: TriageJob;
  beforeEach(() => {
    s = setup();
    triage = new TriageJob(s.engine);
    s.p.cfg.labels.needs_triage = null;
    s.p.cfg.labels.question = null;
    s.p.cfg.jobs.triage.queue = "no:label";
  });

  it("triages unlabelled tickets, and a spec marker takes them out of the queue", async () => {
    s.f.addIssue(R, 40);
    s.f.addIssue(R, 41, { labels: ["bug"] });
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started.map((r) => r.prompt.split("\n")[0])).toEqual(["/github-automation:triage game#40"]);
    const run = s.runner.last();
    s.f.comment(R, 40, `${formatMarker("spec", { run: run.runId, outcome: "ready" })}\nSpec.`);
    s.runner.end(run.runId, { report: { status: "done", summary: "Spec posted" } });
    await settle();
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(1);
    expect(s.f.writes.some((w) => w.startsWith("label"))).toBe(false);
  });

  it("an unanswered triage question keeps the ticket out until someone answers", async () => {
    s.f.addIssue(R, 42);
    await triage.cycle(s.p, { force: true });
    const run = s.runner.last();
    s.f.comment(R, 42, `${formatMarker("question", { run: run.runId, job: "triage" })}\nWhich map?`);
    s.runner.end(run.runId, { report: { status: "question", question: "Which map?" } });
    await settle();
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(1);
    s.f.comment(R, 42, "The forest.", "owner", new Date(Date.now() + 1000));
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(2);
  });
});

describe("triage requeue guard", () => {
  it("never moves an answered implementation question back to triage", async () => {
    const s = setup();
    const triage = new TriageJob(s.engine);
    s.f.addIssue(R, 43, { labels: ["ai-ready", "question"] });
    s.f.comment(R, 43, `${formatMarker("question", { run: "impl-1", job: "implement" })}\nRed or blue?`);
    s.f.comment(R, 43, "Blue.", "owner", new Date(Date.now() + 1000));
    await triage.cycle(s.p, { force: true });
    expect(s.f.issues.get(`${R}#43`)!.labels).toEqual(["ai-ready", "question"]);
    expect(s.runner.started).toHaveLength(0);
  });
});

describe("implementation job", () => {
  let s: ReturnType<typeof setup>;
  let impl: ImplementationJob;
  beforeEach(() => {
    s = setup();
    impl = new ImplementationJob(s.engine);
  });

  it("asks, waits for an answer, then resumes the same session", async () => {
    s.f.addIssue(R, 10, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    const first = s.runner.last();
    expect(first.prompt.startsWith("/github-automation:implement game#10")).toBe(true);
    expect(s.f.issues.get(`${R}#10`)!.assignees).toEqual(["bot"]);

    s.f.comment(R, 10, `${formatMarker("question", { run: first.runId, job: "implement" })}\nRed or blue?`);
    s.runner.end(first.runId, { report: { status: "question", question: "Red or blue?" } });
    await settle();
    expect(s.store.getRun(first.runId)!.status).toBe("waiting");
    expect(s.f.issues.get(`${R}#10`)!.labels).toContain("question");
    expect(s.store.openNeedsYou(R)[0]!.kind).toBe("question");

    await impl.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(1);

    const ans = s.f.comment(R, 10, "Blue.", "owner", new Date(Date.now() + 1000));
    await impl.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(2);
    const second = s.runner.last();
    expect(second.resume).toBe(true);
    expect(second.sessionId).toBe(first.sessionId);
    expect(second.prompt).toContain(`issuecomment-${ans.id}`);
    expect(s.f.issues.get(`${R}#10`)!.labels).not.toContain("question");
    expect(s.store.openNeedsYou(R)).toEqual([]);
    // The claim stays held across the resume.
    expect(s.engine.claimFor(`${R}#10`, "implement")).toBeDefined();
  });

  it("resumes for the next slice", async () => {
    s.f.addIssue(R, 11, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    s.runner.end(s.runner.last().runId, { report: { status: "done", summary: "Slice 1", more_slices: true } });
    await settle();
    expect(s.runner.started).toHaveLength(2);
    expect(s.runner.last().prompt).toMatch(/next slice/);
  });

  it("gives the ticket back on a usage limit and pauses new runs", async () => {
    s.f.addIssue(R, 12, { labels: ["ai-ready"] });
    s.f.addIssue(R, 13, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(2);
    s.runner.end(s.runner.started[0]!.runId, { usageLimited: { resetsAt: new Date(Date.now() + 3600_000) } });
    await settle();
    expect(s.engine.canStartRuns()).toBe(false);
    expect(s.f.issues.get(`${R}#12`)!.assignees).toEqual([]);
    expect(s.engine.claimFor(`${R}#12`, "implement")).toBeUndefined();
    // No "stopped working" comment for a usage limit.
    expect(s.f.comments.get(`${R}#12`)!.some((c) => /stopped working/.test(c.body))).toBe(false);
    expect(s.store.openNeedsYou().some((n) => n.kind === "usage")).toBe(true);
  });

  it("gives up with a comment when a run fails without a PR", async () => {
    s.f.addIssue(R, 14, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    s.runner.end(s.runner.last().runId, { report: { status: "failed", summary: "Could not build" } });
    await settle();
    expect(s.f.issues.get(`${R}#14`)!.assignees).toEqual([]);
    expect(s.f.comments.get(`${R}#14`)!.some((c) => /stopped working.*Could not build/.test(c.body))).toBe(true);
  });

  it("respects the per-instance cap", async () => {
    for (let n = 20; n < 25; n++) s.f.addIssue(R, n, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(s.p.cfg.jobs.implementation.cap_per_instance);
  });

  it("asks for approval only when the spec marker or the project says so", async () => {
    s.f.addIssue(R, 26, { labels: ["ai-ready"] });
    s.f.comment(R, 26, `${formatMarker("spec", { run: "t-1", outcome: "ready", approval: "required" })}
Spec.`);
    s.f.addIssue(R, 27, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    const [a, b] = s.runner.started;
    expect(a!.prompt).toContain("needs_approval: true");
    expect(b!.prompt).toContain("needs_approval: false");
    expect(s.store.openNeedsYou(R).map((n) => [n.kind, n.ref])).toEqual([["approval", `${R}#26`]]);
  });

  it("with a search queue, builds only tickets with a ready spec and no open question", async () => {
    s.p.cfg.labels.ready = null;
    s.p.cfg.labels.question = null;
    s.p.cfg.jobs.implementation.queue = "label:bug";
    s.f.addIssue(R, 30, { labels: ["bug"] });
    s.f.addIssue(R, 31, { labels: ["bug"] });
    s.f.comment(R, 31, `${formatMarker("spec", { run: "t-1", outcome: "other" })}
Not a bug.`);
    s.f.addIssue(R, 32, { labels: ["bug"] });
    s.f.comment(R, 32, `${formatMarker("spec", { run: "t-2", outcome: "ready" })}
Spec.`);
    s.f.comment(R, 32, `${formatMarker("question", { run: "t-3", job: "triage" })}
Which map?`, "bot", new Date(Date.now() + 1000));
    s.f.addIssue(R, 33, { labels: ["bug"] });
    s.f.comment(R, 33, `${formatMarker("spec", { run: "t-4", outcome: "ready" })}
Spec.`);
    await impl.cycle(s.p, { force: true });
    expect(s.runner.started.map((r) => r.prompt.split("\n")[0])).toEqual(["/github-automation:implement game#33"]);
  });

  it("continues an older session's handoff branch", async () => {
    s.f.addIssue(R, 34, { labels: ["ai-ready"] });
    s.f.comment(R, 34, `${formatMarker("handoff", { branch: "claude/fix-34" })}
Pushed my work so far.`, "owner");
    await impl.cycle(s.p, { force: true });
    expect(s.runner.last().prompt).toContain("branch: claude/fix-34");
    expect(s.runner.last().prompt).toMatch(/note: https:\/\/github.com\/o\/game\/issues\/34#issuecomment-\d+/);
  });

  it("skips a ticket waiting on a question", async () => {
    s.f.addIssue(R, 28, { labels: ["ai-ready", "question"] });
    await impl.cycle(s.p, { force: true });
    expect(s.runner.started).toHaveLength(0);
  });
});

describe("session folders", () => {
  it("gives the run its session folder, repo paths and env, and reports a shared checkout it can't pull", async () => {
    const parsed = parseProjectConfig(
      `version: 1\nname: T\nrepos:\n  - { repo: ${R}, short: game, default: true, workers_start_here: true }\n  - { repo: o/game-content, short: content, path_env: [CONTENT_DIR] }\n`,
    );
    if (!parsed.ok) throw new Error(parsed.errors.join("; "));
    const s = setup();
    s.p.cfg = parsed.config;
    s.p.entry.checkout = path.join(os.tmpdir(), "code", "game");
    s.wt.pulls.push({ checkout: "", result: { ok: true, moved: false } }, { checkout: "", result: { ok: false, moved: false, why: "x has uncommitted changes" } });
    const impl = new ImplementationJob(s.engine);
    s.f.addIssue(R, 50, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    const spec = s.runner.last();
    const session = path.dirname(spec.cwd);
    expect(path.basename(spec.cwd)).toBe("game");
    expect(spec.env).toEqual({ NIGHTSHIFT_SESSION_DIR: session, CONTENT_DIR: path.join(os.tmpdir(), "code", "game-content") });
    const shots = path.join(process.env.NIGHTSHIFT_HOME!, "screenshots", path.relative(path.join(process.env.NIGHTSHIFT_HOME!, "worktrees"), session));
    expect(spec.addDirs).toEqual([session, s.p.entry.checkout, path.join(os.tmpdir(), "code", "game-content"), shots]);
    expect(fs.existsSync(shots)).toBe(true);
    expect(spec.prompt).toContain(`screenshots: ${shots}`);
    expect(spec.prompt).toContain(`worktree_path: ${path.join(session, "game-content")}`);
    expect(s.store.openNeedsYou(R).map((n) => [n.kind, n.ref])).toEqual([["checkout", "checkout:o/game-content"]]);
  });

  it("tells sessions when a shared checkout moves, and says so when a waiting run resumes", async () => {
    const s = setup();
    const impl = new ImplementationJob(s.engine);
    s.f.addIssue(R, 51, { labels: ["ai-ready"] });
    await impl.cycle(s.p, { force: true });
    const first = s.runner.last();
    s.f.comment(R, 51, `${formatMarker("question", { run: first.runId, job: "implement" })}\nRed or blue?`);
    s.runner.end(first.runId, { report: { status: "question", question: "Red or blue?" } });
    await settle();
    await new Promise((r) => setTimeout(r, 20));
    s.wt.pulls.push({ checkout: "", result: { ok: true, moved: true, from: "a".repeat(40), to: "b".repeat(40) } });
    await s.engine.syncShared(s.p, R, "after merging");
    const notices = fs.readFileSync(path.join(path.dirname(first.cwd), "notices.md"), "utf8");
    expect(notices).toContain("aaaaaaa..bbbbbbb (after merging)");
    s.f.comment(R, 51, "Blue.", "owner", new Date(Date.now() + 1000));
    await impl.cycle(s.p, { force: true });
    expect(s.runner.last().prompt).toContain("The shared checkouts moved while you waited");
  });
});
