import { describe, expect, it } from "vitest";
import { adoptedBody, prCandidates } from "../src/adopt.js";
import { buildBrief } from "../src/brief.js";
import { blockedByOrder, gateFailures, mergeSubject, planBatch, runMarkerOf, type Candidate } from "../src/jobs/pullRequests.js";
import { backoffState } from "../src/jobs/triage.js";
import { linkedTickets, fullRef } from "../src/jobs/implementation.js";
import { parseMarkers } from "../src/markers.js";
import { parseProjectConfig } from "../src/projectConfig.js";
import { parseReport } from "../src/report.js";
import { DENY, claudeArgs, shadowedPlugins } from "../src/runner.js";
import type { RunRow } from "../src/store.js";
import { releaseNoteWorkflow } from "../src/templates.js";
import { makePR } from "./fakes.js";

const cfgText = `version: 1
name: Test
repos:
  - { repo: o/game, short: game, default: true, workers_start_here: true }
  - { repo: o/content, short: content }
jobs:
  pull_requests:
    release: { batch_marker: "[skip ci]", releases_on: merge_to_default }
    merge_order: [content, game]
release_notes: { channel: discord }
`;
const parsed = parseProjectConfig(cfgText);
if (!parsed.ok) throw new Error(parsed.errors.join("; "));
const cfg = parsed.config;
const shortOf = (repo: string) => cfg.repos.find((r) => r.repo === repo)!.short;

function cand(repo: string, n: number, ticket: string, playerFacing: boolean): Candidate {
  return { pr: makePR({ repo, number: n }), marker: { runId: `r${n}`, ticket, instance: "i", playerFacing } };
}

describe("run report", () => {
  it("takes the last fenced report block", () => {
    const text = 'Notes\n```json\n{"nightshift_report":1,"status":"failed"}\n```\nthen\n```json\n{"nightshift_report":1,"status":"done","summary":"ok","question":"","more_slices":true}\n```';
    const r = parseReport(text)!;
    expect(r.status).toBe("done");
    expect(r.more_slices).toBe(true);
    expect(r.question).toBeUndefined();
  });
  it("returns null without a valid report", () => {
    expect(parseReport("no report")).toBeNull();
    expect(parseReport('```json\n{"nightshift_report":1,"status":"weird"}\n```')).toBeNull();
  });
});

describe("brief", () => {
  it("starts with the skill and carries the claim and labels", () => {
    const b = buildBrief({ runId: "r1", instance: "me@pc", job: "implement", target: "o/game#5", targetShort: "game#5", config: cfg, claim: { comment_id: 42, job: "implement" } });
    expect(b.startsWith("/github-automation:implement game#5")).toBe(true);
    expect(b).toContain("comment_id: 42");
    expect(b).toContain('batch_marker: "[skip ci]"');
    expect(b).not.toContain("voice:");
  });
});

describe("merge planning", () => {
  it("gate lists every failure", () => {
    const pr = makePR({ repo: "o/game", number: 1, isDraft: true, checks: "FAILURE", mergeStateStatus: "BLOCKED", baseRefName: "dev" });
    expect(gateFailures(pr, { defaultBranch: "main", held: true })).toEqual(["draft", "state=BLOCKED", "base is dev", "held"]);
    // Checks are GitHub's business: a CLEAN PR with a failing optional check still merges.
    expect(gateFailures(makePR({ repo: "o/game", number: 2, checks: "FAILURE" }), { defaultBranch: "main" })).toEqual([]);
    expect(gateFailures(makePR({ repo: "o/game", number: 3, mergeStateStatus: "HAS_HOOKS" }), { defaultBranch: "main" })).toEqual([]);
    expect(gateFailures(makePR({ repo: "o/game", number: 4, mergeStateStatus: "UNSTABLE" }), { defaultBranch: "main" })).toEqual(["state=UNSTABLE"]);
  });

  it("orders by merge_order and releases on the last player-facing merge", () => {
    const batch = [cand("o/game", 3, "o/game#1", true), cand("o/content", 4, "o/game#1", false), cand("o/game", 5, "o/game#2", false)];
    const plan = planBatch(batch, { mergeOrder: cfg.jobs.pull_requests.merge_order, shortOf, batchMarker: "[skip ci]", othersMerging: false });
    expect(plan.map((p) => [p.pr.number, p.batchMarker])).toEqual([
      [4, true],
      [5, true],
      [3, false],
    ]);
  });

  it("marks every merge when another instance is merging", () => {
    const plan = planBatch([cand("o/game", 3, "t", true)], { mergeOrder: [], shortOf, batchMarker: "[skip ci]", othersMerging: true });
    expect(plan[0]!.batchMarker).toBe(true);
  });

  it("holds a game PR while its ticket's content PR is ready", () => {
    const game = cand("o/game", 3, "o/game#1", true);
    const content = cand("o/content", 4, "o/game#1", false);
    expect(blockedByOrder(game, [game, content], ["content", "game"], shortOf)).toBe(true);
    expect(blockedByOrder(content, [game, content], ["content", "game"], shortOf)).toBe(false);
  });

  it("builds the merge subject with the marker", () => {
    expect(mergeSubject(makePR({ repo: "o/game", number: 9, headRefName: "claude/x" }), "[skip ci]")).toBe("Merge pull request #9 from o/claude/x [skip ci]");
  });

  it("treats same-repo PRs with an implement run marker as ours, no label needed", () => {
    const body = adoptedBody("Fix", { runId: "r1", ticket: "o/game#1", instance: "me@pc", playerFacing: true });
    expect(runMarkerOf(makePR({ repo: "o/game", number: 1, body }))).toMatchObject({ ticket: "o/game#1", playerFacing: true });
    expect(runMarkerOf(makePR({ repo: "o/game", number: 1, body: "no marker" }))).toBeNull();
    expect(runMarkerOf(makePR({ repo: "o/game", number: 1, body, isCrossRepository: true }))).toBeNull();
  });
});

describe("tickets", () => {
  it("links tickets through closing refs and run markers", () => {
    const body = adoptedBody("", { runId: "r", ticket: "o/game#7", instance: "i", playerFacing: false });
    const l = linkedTickets([makePR({ repo: "o/game", number: 1, closingIssues: [{ repo: "o/content", number: 2 }] }), makePR({ repo: "o/game", number: 2, body })]);
    expect([...l].sort()).toEqual(["o/content#2", "o/game#7"]);
  });

  it("expands short refs", () => {
    expect(fullRef({ cfg } as never, "content#12")).toBe("o/content#12");
    expect(fullRef({ cfg } as never, "nope#1")).toBeNull();
  });

  it("backs off after a failure and gives up after three", () => {
    const now = new Date("2026-03-01T12:00:00Z");
    const run = (min: number, outcome = "failed"): RunRow =>
      ({ job: "triage", status: "failed", outcome, ended_at: new Date(now.getTime() - min * 60_000).toISOString() }) as RunRow;
    expect(backoffState([], "triage", now)).toBe("ok");
    expect(backoffState([run(10)], "triage", now)).toBe("wait");
    expect(backoffState([run(40)], "triage", now)).toBe("ok");
    expect(backoffState([run(40, "usage-limit")], "triage", now)).toBe("ok");
    expect(backoffState([run(300), run(200), run(100)], "triage", now)).toBe("exhausted");
  });
});

describe("adopt", () => {
  it("lists only the owner's unmarked worker PRs", () => {
    const prs = [
      makePR({ repo: "o/game", number: 1, closingIssues: [{ repo: "o/game", number: 9 }] }),
      makePR({ repo: "o/game", number: 2, headRefName: "feature/x" }),
      makePR({ repo: "o/game", number: 3, author: "alice" }),
      makePR({ repo: "o/game", number: 4, body: adoptedBody("", { runId: "r", ticket: "o/game#1", instance: "i", playerFacing: false }) }),
    ];
    expect(prCandidates(prs, "bot", /^claude\//).map((c) => [c.pr.number, c.ticket])).toEqual([[1, "o/game#9"]]);
  });

  it("adds a parseable run marker", () => {
    const b = adoptedBody("Body", { runId: "adopt-1", ticket: "o/game#9", instance: "me@pc", playerFacing: false });
    expect(parseMarkers(b)[0]).toMatchObject({ kind: "run", fields: { id: "adopt-1", job: "implement" } });
  });
});

describe("runner safety", () => {
  it("passes deny rules and never uses a shell", () => {
    const args = claudeArgs(
      { runId: "r", job: "implement", cwd: ".", prompt: "x", sessionId: "s", timeoutMin: 1, transcriptPath: "t", plugins: [] },
      ["/p/github-automation"],
    );
    expect(args).toContain("--disallowedTools");
    expect(DENY.some((d) => d.includes("gh pr merge"))).toBe(true);
    expect(args).not.toContain("x");
  });

  it("turns off installed copies of the bundled plugins for the run only", () => {
    const installed = [
      { id: "sdlc@market", enabled: true, scope: "user" },
      { id: "github-automation@market", enabled: false, scope: "user" },
      { id: "reckless-realms@market", enabled: true, scope: "user" },
      { id: "sdlc@inline", enabled: true, scope: "session" },
    ];
    const dirs = ["/p/github-automation", "/p/sdlc"];
    const shadowed = shadowedPlugins(installed, dirs);
    expect(shadowed).toEqual(["sdlc@market"]);
    const args = claudeArgs({ runId: "r", job: "implement", cwd: ".", prompt: "x", sessionId: "s", timeoutMin: 1, transcriptPath: "t", plugins: [] }, dirs, shadowed);
    const i = args.indexOf("--settings");
    expect(JSON.parse(args[i + 1]!)).toEqual({ enabledPlugins: { "sdlc@market": false } });
    expect(claudeArgs({ runId: "r", job: "implement", cwd: ".", prompt: "x", sessionId: "s", timeoutMin: 1, transcriptPath: "t", plugins: [] }, dirs)).not.toContain("--settings");
  });
});

describe("release-note workflow", () => {
  it("reads the webhook from the secret and passes inputs only through env", () => {
    const y = releaseNoteWorkflow("NIGHTSHIFT_DISCORD_WEBHOOK");
    expect(y).toContain("${{ secrets.NIGHTSHIFT_DISCORD_WEBHOOK }}");
    const run = y.slice(y.indexOf("run: |"));
    expect(run).not.toContain("${{");
    expect(() => releaseNoteWorkflow("bad name")).toThrow();
  });
});
