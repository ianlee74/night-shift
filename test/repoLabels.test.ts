import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { AppSettingsSchema } from "../src/appSettings.js";
import { buildBrief } from "../src/brief.js";
import { Engine, type ProjectCtx } from "../src/engine.js";
import { ImplementationJob } from "../src/jobs/implementation.js";
import { TriageJob } from "../src/jobs/triage.js";
import { formatMarker } from "../src/markers.js";
import { parseProjectConfig, type ProjectConfig } from "../src/projectConfig.js";
import { labelsFor, readyQueue, triageQueue } from "../src/queue.js";
import { Store } from "../src/store.js";
import { FakeGitHub, FakeRunner, fakeWorktrees, settle } from "./fakes.js";

process.env.NIGHTSHIFT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ap-home-"));

const GAME = "o/game";
const CONTENT = "o/content";
const YAML = `version: 1
name: T
repos:
  - { repo: ${GAME}, short: game, default: true, workers_start_here: true }
  - repo: ${CONTENT}
    short: content
    labels: { needs_triage: triage-me, ready: ready, question: null }
labels: { needs_triage: needs-triage, ready: "AI READY", question: question, manual_review: "NEEDS MANUAL REVIEW" }
`;

function cfgOf(text: string): ProjectConfig {
  const r = parseProjectConfig(text);
  if (!r.ok) throw new Error(r.errors.join("; "));
  return r.config;
}

describe("per-repo labels", () => {
  it("lays a repo's own names over the project's", () => {
    const cfg = cfgOf(YAML);
    expect(labelsFor(cfg, GAME)).toEqual({ needs_triage: "needs-triage", ready: "AI READY", question: "question", manual_review: "NEEDS MANUAL REVIEW" });
    expect(labelsFor(cfg, CONTENT)).toEqual({ needs_triage: "triage-me", ready: "ready", question: null, manual_review: "NEEDS MANUAL REVIEW" });
    expect(labelsFor(cfg, "O/Content").ready).toBe("ready");
    expect(triageQueue(cfg, CONTENT)).toEqual({ label: "triage-me" });
    expect(readyQueue(cfg, GAME)).toEqual({ label: "AI READY" });
  });

  it("picks the repo's queue search, then its own label, then the project's search, then the project's label", () => {
    const cfg = cfgOf(`version: 1
name: T
repos:
  - { repo: o/a, short: a, default: true }
  - { repo: o/b, short: b, queues: { triage: "no:label" } }
  - { repo: o/c, short: c, labels: { needs_triage: bugs } }
  - { repo: o/d, short: d }
jobs: { triage: { queue: "label:bug" } }
`);
    expect(triageQueue(cfg, "o/b")).toEqual({ search: "no:label" });
    expect(triageQueue(cfg, "o/c")).toEqual({ label: "bugs" });
    expect(triageQueue(cfg, "o/d")).toEqual({ search: "label:bug" });
    expect(readyQueue(cfg, "o/d")).toEqual({ label: "ai-ready" });
  });

  it("rejects a repo left with no triage queue, naming it", () => {
    const r = parseProjectConfig(`version: 1
name: T
repos:
  - { repo: o/a, short: a, default: true }
  - { repo: o/b, short: b, labels: { needs_triage: null } }
`);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/triage queue for b/);
    const fixed = parseProjectConfig(`version: 1
name: T
repos:
  - { repo: o/a, short: a, default: true }
  - { repo: o/b, short: b, labels: { needs_triage: null }, queues: { triage: "no:label" } }
`);
    expect(fixed.ok).toBe(true);
  });

  it("rejects unknown keys in a repo's labels", () => {
    expect(parseProjectConfig(`version: 1\nname: T\nrepos:\n  - { repo: o/a, short: a, default: true, labels: { redy: x } }\n`).ok).toBe(false);
  });

  it("gives the brief the target repo's labels, and every repo's", () => {
    const cfg = cfgOf(YAML);
    const brief = buildBrief({ job: "triage", runId: "r1", instance: "i", target: `${CONTENT}#5`, targetShort: "content#5", config: cfg } as never);
    const yaml = /```yaml\n([\s\S]*?)\n```/.exec(brief)![1]!;
    const data = parseYaml(yaml) as { project: { labels: unknown; repos: { short: string; labels: { ready: unknown } }[] } };
    expect(data.project.labels).toEqual(labelsFor(cfg, CONTENT));
    expect(data.project.repos.find((r) => r.short === "game")!.labels.ready).toBe("AI READY");
  });
});

function setup() {
  const f = new FakeGitHub("bot");
  f.perms.set("owner", "admin");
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
  });
  const p: ProjectCtx = {
    key: GAME,
    entry: { repo: GAME, checkout: os.tmpdir(), enabled: true, automation: true, paused: [] } as never,
    cfg: cfgOf(YAML),
    defaultBranch: "main",
  };
  return { f, runner, store, engine, p };
}

describe("jobs across repos with different labels", () => {
  it("triage reads each repo's queue label and handles a question with that repo's labels", async () => {
    const s = setup();
    const triage = new TriageJob(s.engine);
    s.f.addIssue(GAME, 1, { labels: ["needs-triage"] });
    s.f.addIssue(CONTENT, 2, { labels: ["triage-me"] });
    s.f.addIssue(CONTENT, 3, { labels: ["needs-triage"] }); // the project's name, not content's
    await triage.cycle(s.p, { force: true });
    expect(s.runner.started.map((r) => r.prompt.split("\n")[0]).sort()).toEqual([
      "/github-automation:triage content#2",
      "/github-automation:triage game#1",
    ]);
    const run = s.runner.started.find((r) => r.prompt.startsWith("/github-automation:triage content#2"))!;
    s.f.comment(CONTENT, 2, `${formatMarker("question", { run: run.runId, job: "triage" })}\nWhich item?`);
    s.runner.end(run.runId, { report: { status: "question", question: "Which item?" } });
    await settle();
    // content uses no question label: triage-me comes off and nothing is added.
    expect(s.f.issues.get(`${CONTENT}#2`)!.labels).toEqual([]);
    expect(s.store.openNeedsYou(GAME).map((n) => n.ref)).toEqual([`${CONTENT}#2`]);
  });

  it("implementation picks up each repo's ready label", async () => {
    const s = setup();
    const impl = new ImplementationJob(s.engine);
    s.f.addIssue(GAME, 10, { labels: ["AI READY"] });
    s.f.addIssue(CONTENT, 11, { labels: ["ready"] });
    s.f.addIssue(CONTENT, 12, { labels: ["AI READY"] });
    await impl.cycle(s.p, { force: true });
    expect(s.runner.started.map((r) => r.prompt.split("\n")[0]).sort()).toEqual([
      "/github-automation:implement content#11",
      "/github-automation:implement game#10",
    ]);
  });
});
