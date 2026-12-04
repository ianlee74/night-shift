import type { Comment, GitHub } from "./client.js";
import { claimsFrom, formatMarker, liveClaims, parseMarkers, type Claim, type Marker } from "./markers.js";

/**
 * Coordination through GitHub comments. Claims, ready and conflict markers count only
 * in comments by accounts with write access to the repo, so an outsider can't block or trigger work.
 */

export type ClaimJob = "triage" | "implement" | "resolve" | "merge";

export const CLAIM_LIFETIME_MS: Record<ClaimJob, number> = {
  triage: 2 * 3600_000,
  implement: 2 * 3600_000,
  resolve: 2 * 3600_000,
  merge: 15 * 60_000,
};

const WRITE = new Set(["admin", "maintain", "write"]);

/** Comments by people with write access only. */
export async function trustedComments(gh: GitHub, repo: string, comments: Comment[]): Promise<Comment[]> {
  const out: Comment[] = [];
  const memo = new Map<string, boolean>();
  for (const c of comments) {
    if (!parseMarkers(c.body).length) continue;
    let ok = memo.get(c.user);
    if (ok === undefined) {
      ok = WRITE.has(await gh.permission(repo, c.user));
      memo.set(c.user, ok);
    }
    if (ok) out.push(c);
  }
  return out;
}

export async function trustedMarkers(
  gh: GitHub,
  repo: string,
  n: number,
  comments?: Comment[],
): Promise<{ comment: Comment; marker: Marker }[]> {
  const all = comments ?? (await gh.listComments(repo, n));
  const trusted = await trustedComments(gh, repo, all);
  return trusted.flatMap((c) => parseMarkers(c.body).map((marker) => ({ comment: c, marker })));
}

export async function claimsOn(gh: GitHub, repo: string, n: number, comments?: Comment[]): Promise<Claim[]> {
  const all = comments ?? (await gh.listComments(repo, n));
  return claimsFrom(await trustedComments(gh, repo, all));
}

export function liveClaim(claims: Claim[], job: ClaimJob, now = new Date()): Claim | undefined {
  return liveClaims(claims, job, CLAIM_LIFETIME_MS[job], now)[0];
}

export interface HeldClaim {
  repo: string;
  number: number;
  job: ClaimJob;
  runId: string;
  instance: string;
  commentId: number;
  body: string;
}

function claimBody(job: ClaimJob, runId: string, instance: string, what: string): string {
  return `${formatMarker("claim", { job, run: runId, instance })}\n${what} by Night Shift (${instance}).`;
}

const CLAIM_TEXT: Record<ClaimJob, string> = {
  triage: "Triaging",
  implement: "Implementing",
  resolve: "Resolving the merge conflict",
  merge: "Merging",
};

/**
 * Posts a claim, re-reads, and keeps it only if it is the earliest live claim (current W2 rules).
 * A losing claim is released at once. Returns the held claim, or null if another claim won.
 */
export async function tryClaim(
  gh: GitHub,
  repo: string,
  n: number,
  job: ClaimJob,
  runId: string,
  instance: string,
): Promise<HeldClaim | null> {
  const body = claimBody(job, runId, instance, CLAIM_TEXT[job]);
  const posted = await gh.postComment(repo, n, body);
  const claims = await claimsOn(gh, repo, n);
  const winner = liveClaim(claims, job);
  const held: HeldClaim = { repo, number: n, job, runId, instance, commentId: posted.id, body };
  if (winner && winner.commentId === posted.id) return held;
  await releaseClaim(gh, held, "Another claim came first.");
  return null;
}

export async function releaseClaim(gh: GitHub, c: HeldClaim, why = ""): Promise<void> {
  const text = `${c.body}${why ? `\n\n${why}` : ""}\n\nReleased.`;
  await gh.updateComment(c.repo, c.commentId, text);
}

/** Renews a long claim by editing it, which moves its updated_at (the lifetime clock). */
export async function renewClaim(gh: GitHub, c: HeldClaim, now = new Date()): Promise<void> {
  await gh.updateComment(c.repo, c.commentId, `${c.body}\n\nStill working (${now.toISOString()}).`);
}

/** First marker of a kind matching a predicate, among trusted comments, oldest first. */
export function firstMarker(
  markers: { comment: Comment; marker: Marker }[],
  kind: Marker["kind"],
  pred: (f: Record<string, string>) => boolean = () => true,
) {
  return markers
    .filter((m) => m.marker.kind === kind && pred(m.marker.fields))
    .sort((a, b) => a.comment.created_at.localeCompare(b.comment.created_at) || a.comment.id - b.comment.id)[0];
}

/** The first comment after the latest trusted question marker from a write-access user with no marker. */
export async function findAnswer(gh: GitHub, repo: string, n: number): Promise<{ url: string; by: string } | null> {
  const comments = await gh.listComments(repo, n);
  const trusted = await trustedComments(gh, repo, comments);
  const q = trusted.filter((c) => parseMarkers(c.body).some((m) => m.kind === "question")).at(-1);
  if (!q) return null;
  for (const c of comments) {
    if (c.created_at < q.created_at || c.id === q.id) continue;
    if (parseMarkers(c.body).length) continue;
    if (WRITE.has(await gh.permission(repo, c.user))) {
      return { url: `https://github.com/${repo}/issues/${n}#issuecomment-${c.id}`, by: c.user };
    }
  }
  return null;
}

/** The text of a claim comment without what was appended later ("Still working", "Released."). */
function claimBodyOf(text: string): string {
  const i = text.indexOf("\n\n");
  return i < 0 ? text.trimEnd() : text.slice(0, i);
}

/**
 * Our unreleased claims on an issue or PR, found from its comments by instance, so a claim can be
 * renewed or released after a restart without having been kept in memory.
 */
export async function ownClaims(gh: GitHub, repo: string, n: number, instance: string, job?: ClaimJob, comments?: Comment[]): Promise<HeldClaim[]> {
  const all = comments ?? (await gh.listComments(repo, n));
  const out: HeldClaim[] = [];
  for (const c of claimsFrom(all)) {
    if (c.released || c.instance !== instance || (job && c.job !== job)) continue;
    const comment = all.find((x) => x.id === c.commentId)!;
    out.push({ repo, number: n, job: c.job as ClaimJob, runId: c.run, instance, commentId: c.commentId, body: claimBodyOf(comment.body) });
  }
  return out;
}
