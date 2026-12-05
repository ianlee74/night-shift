import type { PullRequest } from "./client.js";
import { formatMarker, parseMarkers } from "./markers.js";

/**
 * Pure helpers about refs and pull requests, ported from Night Shift 1's jobs (legacy/src/jobs/
 * pullRequests.ts, implementation.ts and adopt.ts). No GitHub calls here.
 */

export interface Ref {
  repo: string;
  number: number;
}

export function refOf(repo: string, n: number): string {
  return `${repo}#${n}`;
}

/** "owner/name#12" → {repo, number}; null when it isn't one. */
export function parseRef(ref: string): Ref | null {
  const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(ref.trim());
  return m ? { repo: m[1]!, number: Number(m[2]) } : null;
}

/** Turns a short ref ("game#150") or a full one into a full one, using the configured repos. */
export function fullRef(repos: { repo: string; short: string }[], ref: string): string | null {
  const i = ref.lastIndexOf("#");
  if (i < 1) return null;
  const head = ref.slice(0, i);
  const n = Number(ref.slice(i + 1));
  if (!Number.isInteger(n) || n <= 0) return null;
  const r = repos.find((x) => x.short === head || x.repo.toLowerCase() === head.toLowerCase());
  return r ? refOf(r.repo, n) : null;
}

export interface RunMarker {
  runId: string;
  ticket: string;
  instance: string;
  playerFacing: boolean;
}

/**
 * The body's run marker, if the PR could be Night Shift's: not from a fork and carrying an
 * implement run marker. The author's write access is checked separately.
 */
export function runMarkerOf(pr: Pick<PullRequest, "isCrossRepository" | "body">): RunMarker | null {
  if (pr.isCrossRepository) return null;
  const m = parseMarkers(pr.body).find((x) => x.kind === "run" && x.fields.job === "implement");
  if (!m) return null;
  return { runId: m.fields.id!, ticket: m.fields.ticket!, instance: m.fields.instance!, playerFacing: m.fields.player_facing === "true" };
}

/** A PR body with a run marker added, so later cycles (and Night Shift 1) know the PR is ours. */
export function bodyWithRunMarker(body: string, f: RunMarker): string {
  const marker = formatMarker("run", { id: f.runId, ticket: f.ticket, job: "implement", instance: f.instance, player_facing: String(f.playerFacing) });
  return `${body.trimEnd()}\n\n${marker}\n`;
}

/**
 * Why a PR doesn't pass the merge gate (empty when it does). What a merge needs (checks, reviews)
 * is the repo's own GitHub setup: the gate asks GitHub whether it can merge (CLEAN, or HAS_HOOKS),
 * and adds only the draft, base-branch and hold checks. UNSTABLE (a non-required check failing)
 * keeps waiting.
 */
export function gateFailures(pr: PullRequest, o: { defaultBranch: string; held?: boolean }): string[] {
  const out: string[] = [];
  if (pr.isDraft) out.push("draft");
  if (pr.mergeable !== "MERGEABLE") out.push(`mergeable=${pr.mergeable}`);
  if (pr.mergeStateStatus !== "CLEAN" && pr.mergeStateStatus !== "HAS_HOOKS") out.push(`state=${pr.mergeStateStatus}`);
  if (pr.baseRefName !== o.defaultBranch) out.push(`base is ${pr.baseRefName}`);
  if (o.held) out.push("held");
  return out;
}

/** A hold marker on this head: someone gave up on it, so nothing merges it until new commits. */
export function heldAt(markers: { marker: { kind: string; fields: Record<string, string> } }[], head: string): boolean {
  return markers.some((m) => m.marker.kind === "hold" && !!m.marker.fields.head && head.startsWith(m.marker.fields.head));
}

export function mergeSubject(pr: PullRequest, batchMarker: string | null): string {
  const owner = pr.repo.split("/")[0];
  return `Merge pull request #${pr.number} from ${owner}/${pr.headRefName}${batchMarker ? ` ${batchMarker}` : ""}`;
}

/** Tickets the PRs are for: their closing references and run markers. Lower case. */
export function linkedTickets(prs: PullRequest[]): Set<string> {
  const out = new Set<string>();
  for (const pr of prs) {
    for (const c of pr.closingIssues) out.add(refOf(c.repo, c.number).toLowerCase());
    for (const m of parseMarkers(pr.body)) if (m.kind === "run") out.add(m.fields.ticket!.toLowerCase());
  }
  return out;
}

/** Why an open PR needs maintenance (conflict or failing checks), or null. */
export function maintenanceProblem(pr: PullRequest): "conflict" | "checks" | null {
  if (pr.mergeable === "CONFLICTING") return "conflict";
  if (pr.checks === "FAILURE" || pr.checks === "ERROR") return "checks";
  return null;
}

/** A branch name for a ticket: `<prefix><number>-<slug of the title>`. */
export function branchFor(prefix: string, n: number, title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `${prefix}${n}${slug ? `-${slug}` : ""}`;
}
