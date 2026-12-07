import type { PullRequest } from "./client.js";

/** Pure helpers about refs and pull requests. No GitHub calls here. */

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

/**
 * Why a PR doesn't pass the merge gate (empty when it does). What a merge needs (checks, reviews)
 * is the repo's own GitHub setup: the gate asks GitHub whether it can merge (CLEAN, or HAS_HOOKS),
 * and adds only the draft and base-branch checks. UNSTABLE (a non-required check failing) keeps
 * waiting.
 */
export function gateFailures(pr: PullRequest, o: { defaultBranch: string }): string[] {
  const out: string[] = [];
  if (pr.isDraft) out.push("draft");
  if (pr.mergeable !== "MERGEABLE") out.push(`mergeable=${pr.mergeable}`);
  if (pr.mergeStateStatus !== "CLEAN" && pr.mergeStateStatus !== "HAS_HOOKS") out.push(`state=${pr.mergeStateStatus}`);
  if (pr.baseRefName !== o.defaultBranch) out.push(`base is ${pr.baseRefName}`);
  return out;
}

export function mergeSubject(pr: PullRequest): string {
  const owner = pr.repo.split("/")[0];
  return `Merge pull request #${pr.number} from ${owner}/${pr.headRefName}`;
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
