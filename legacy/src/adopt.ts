import { listQueue, readyQueue } from "./queue.js";
import type { GitHub, Issue, PullRequest } from "./github.js";
import { formatMarker, parseMarkers } from "./markers.js";
import type { ProjectConfig } from "./projectConfig.js";
import { claimsOn } from "./coordinator.js";

/**
 * Cut-over backfill (SPEC §13). Work started by the old supervisors has no run
 * marker or claim, so the jobs would never merge those PRs and would skip those tickets forever.
 * `ns adopt` lists them and changes only what the user confirms, one item at a time.
 */

export interface AdoptPR {
  kind: "pr";
  pr: PullRequest;
  /** Full ref of the ticket the PR closes, if GitHub links one. */
  ticket: string | null;
}

export interface AdoptTicket {
  kind: "ticket";
  issue: Issue;
}

export type AdoptItem = AdoptPR | AdoptTicket;

export const DEFAULT_BRANCH_PATTERN = /^claude\//;

/** Open PRs by the owner from a worker branch, with no run marker yet. */
export function prCandidates(prs: PullRequest[], login: string, branchPattern: RegExp): AdoptPR[] {
  return prs
    .filter(
      (pr) =>
        !pr.isCrossRepository &&
        pr.author.toLowerCase() === login.toLowerCase() &&
        branchPattern.test(pr.headRefName) &&
        !parseMarkers(pr.body).some((m) => m.kind === "run"),
    )
    .map((pr) => {
      const c = pr.closingIssues[0];
      return { kind: "pr" as const, pr, ticket: c ? `${c.repo}#${c.number}` : null };
    });
}

/** Ready tickets assigned to the owner, with no claim comment and no linked open PR. */
export async function ticketCandidates(
  gh: GitHub,
  issues: Issue[],
  login: string,
  linked: Set<string>,
): Promise<AdoptTicket[]> {
  const out: AdoptTicket[] = [];
  for (const issue of issues) {
    if (!issue.assignees.some((a) => a.toLowerCase() === login.toLowerCase())) continue;
    if (linked.has(`${issue.repo}#${issue.number}`.toLowerCase())) continue;
    if ((await claimsOn(gh, issue.repo, issue.number)).length) continue;
    out.push({ kind: "ticket", issue });
  }
  return out;
}

/** The PR body with a run marker appended, so the PR job treats it as a Night Shift PR. */
export function adoptedBody(body: string, f: { runId: string; ticket: string; instance: string; playerFacing: boolean }): string {
  const marker = formatMarker("run", {
    id: f.runId,
    ticket: f.ticket,
    job: "implement",
    instance: f.instance,
    player_facing: String(f.playerFacing),
  });
  return `${body.trimEnd()}\n\n${marker}\n`;
}

export async function findAdoptable(
  gh: GitHub,
  cfg: ProjectConfig,
  login: string,
  branchPattern = DEFAULT_BRANCH_PATTERN,
): Promise<AdoptItem[]> {
  const prs: PullRequest[] = [];
  const ready: Issue[] = [];
  prs.push(...(await gh.listOpenPRsIn(cfg.repos.map((r) => r.repo))));
  for (const r of cfg.repos) ready.push(...(await listQueue(gh, r.repo, readyQueue(cfg, r.repo))));
  const linked = new Set<string>();
  for (const pr of prs) for (const c of pr.closingIssues) linked.add(`${c.repo}#${c.number}`.toLowerCase());
  return [...prCandidates(prs, login, branchPattern), ...(await ticketCandidates(gh, ready, login, linked))];
}
