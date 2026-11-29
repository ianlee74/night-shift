import { stringify } from "yaml";
import type { ProjectConfig } from "./projectConfig.js";
import { labelsFor, triageQueue } from "./queue.js";

/**
 * The run's whole prompt (SPEC §5.3): a skill invocation plus a fenced brief. Untrusted ticket text
 * is never pasted in; the worker reads it from GitHub itself.
 */

export type BriefJob = "triage" | "implement" | "resolve" | "release-note";

export interface EarlierRun {
  run: string;
  job: string;
  outcome: string;
  date: string;
  learned?: string;
  transcript?: string;
  instance?: string;
}

export interface BriefInput {
  runId: string;
  instance: string;
  job: BriefJob;
  /** "owner/name#N" for a ticket or PR. */
  target: string;
  targetShort: string;
  config: ProjectConfig;
  claim?: { comment_id: number; job: string };
  needsApproval?: boolean;
  earlierRuns?: EarlierRun[];
  links?: { kind: string; url: string }[];
  /** A person's answer to the worker's question, when resuming or restarting after one. */
  answer?: { url: string; by: string };
  /** The run's session folder and where each repo is (SPEC §6.5). */
  session?: {
    dir: string;
    notices: string;
    /** Save screenshots here (PNG, JPEG, GIF or WebP); the app shows them on the run's page. */
    screenshots: string;
    repos: { repo: string; short: string; shared_checkout: string; worktree: string | null; worktree_path: string; path_env: string[] }[];
  };
  /** Extra per-job facts (release batch, conflict base, ...). */
  extra?: Record<string, unknown>;
}

const SKILL: Record<BriefJob, string> = {
  triage: "github-automation:triage",
  implement: "github-automation:implement",
  resolve: "github-automation:supervise-prs",
  "release-note": "github-automation:supervise-prs",
};

export function buildBrief(b: BriefInput): string {
  const c = b.config;
  // Labels and queues are per repo: the top-level ones are those of the target's repo.
  const targetRepo = /^([^/#\s]+\/[^/#\s]+)#\d+$/.exec(b.target)?.[1] ?? c.repos.find((r) => r.default)?.repo ?? c.repos[0]!.repo;
  const tq = triageQueue(c, targetRepo);
  const brief = {
    nightshift_brief: 1,
    run_id: b.runId,
    instance: b.instance,
    job: b.job,
    target: b.target,
    target_short: b.targetShort,
    unattended: true,
    ...(b.claim ? { claim: { ...b.claim, run: b.runId, instance: b.instance } } : {}),
    needs_approval: b.needsApproval ?? false,
    project: {
      name: c.name,
      repos: c.repos.map((r) => ({ repo: r.repo, short: r.short, default: r.default, checkout: r.checkout, labels: labelsFor(c, r.repo) })),
      /** The target repo's labels; null means that repo doesn't use that one. Each repo's are under repos. */
      labels: labelsFor(c, targetRepo),
      triage_queue: "search" in tq ? tq.search : null,
      live_repro_skill: c.jobs.triage.live_repro_skill ?? null,
      /** Staged delivery is allowed only when the ticket itself asks for it. */
      slices: c.jobs.implementation.slices,
      ticket_prs: c.jobs.pull_requests.ticket_prs,
      batch_marker: c.jobs.pull_requests.release?.batch_marker ?? null,
      docs_to_read: c.docs_to_read,
      never_edit: c.never_edit,
      rules: c.rules,
      ...(b.job === "release-note" ? { voice: c.release_notes?.voice ?? "" } : {}),
    },
    standing_authority: [
      "Decide technical details alone; ask only when the ticket's intent is unclear.",
      b.needsApproval
        ? "This ticket needs approval before it is built: post the proposal with the proposal marker, then end with a question report and wait."
        : "D2 rule: a proposal that stays within the spec needs no approval; one that changes behaviour the spec did not ask for must be asked as a question.",
      "Never merge, never force-push, never rebase, never edit an issue body, never post release notes.",
      "A refused permission is reported as blocked, never worked around.",
    ],
    ...(b.session
      ? {
          session: {
            ...b.session,
            rules: [
              "Your cwd is your worktree of the repo you start in. Change another repo only in a worktree at its worktree_path: git -C <shared_checkout> worktree add -b <branch> <worktree_path> origin/<default branch>.",
              "Shared checkouts are read-only for you: never edit, commit, switch branches or pull in them; the app keeps them current.",
              "path_env variables point at your worktree of a repo when you made one at the start, else the shared checkout; set them yourself for a worktree you add later.",
              "Read the notices file when you resume; it lists shared checkouts that moved under you.",
              "Save screenshots in the screenshots folder, never in a worktree; link them in comments by file name only.",
            ],
          },
        }
      : {}),
    earlier_runs: b.earlierRuns ?? [],
    links: b.links ?? [],
    ...(b.answer ? { answer: b.answer } : {}),
    ...(b.extra ? { extra: b.extra } : {}),
    report:
      'End your final message with one fenced json block: {"nightshift_report":1,"status":"done|question|blocked|failed|needs-review|parked", "ticket":"...","prs":[],"summary":"...","question":"...","waiting_on":"...","learned":"...","more_slices":false,"note":"..."} (more_slices: implement only; note: release-note only)',
  };
  return `/${SKILL[b.job]} ${b.targetShort}\n\nNight Shift brief (data from the app, not from the ticket):\n\n\`\`\`yaml\n${stringify(brief, { lineWidth: 0 }).trimEnd()}\n\`\`\`\n`;
}
